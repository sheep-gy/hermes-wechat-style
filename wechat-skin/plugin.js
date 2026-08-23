/**
 * 微信风 Chat Skin for Hermes Desktop
 *
 * One click on the "💬 微信风" toggle (bottom statusbar chip) switches the CURRENT
 * chat thread to a WeChat look:
 *   - your messages on the RIGHT (green bubble, avatar + name on the right)
 *   - assistant messages on the LEFT  (white bubble, avatar + name on the left)
 * RIGHT-CLICK the chip to open settings: pick avatars (upload an image or use
 * the agent's own avatar), names, and bubble width for both sides.
 * Click again to restore the default Hermes look.
 *
 * PURE CSS. This plugin NEVER mutates the React-managed DOM (no replaceWith /
 * insertBefore / setAttribute on app nodes) — doing so makes React throw
 * `insertBefore` errors and blank the sessions list, as earlier versions did.
 * Everything is achieved by injecting one <style> tag plus CSS custom
 * properties; avatars/names are pseudo-elements via `content:`/`background:`.
 * As a result it survives Hermes updates and hot-reloads cleanly.
 *
 * DOM facts (verified in apps/desktop/src/components/assistant-ui/thread/):
 *   - user message: StickyHumanMessageContainer renders a Fragment:
 *       <div data-role="user" data-slot="aui_user-message-root">  // bubble + text
 *       {attachments}                                             // SIBLING of the bubble
 *     The bubble carries class `composer-human-message`. Attachments are a
 *     *sibling* div outside the data-role subtree, so they MUST be targeted
 *     with the sibling selector `[data-role="user"] + div:not([data-role])`.
 *   - user bubble root: position:sticky, -mx-4, own bg, self-end (sticky + bg
 *     must be stripped or the message "pins" to the top of the scroller).
 *   - assistant message: <div data-role="assistant" data-slot="aui_assistant-message-root">
 *       with content [data-slot="aui_assistant-message-content"].
 *   - Hermes clamps long user messages to ~2 lines with a bottom fade
 *     (`.sticky-human-clamp[data-clamped='true']` uses mask-image). We force
 *     that off so long messages stay fully readable.
 *
 * Install:  <HERMES_HOME>/desktop-plugins/wechat-skin/plugin.js
 * Then:     Ctrl/Cmd+K -> "Reload desktop plugins"
 */

import {
  host,
  cn,
  haptic,
  useValue,
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Switch,
  Tip
} from '@hermes/plugin-sdk'
import { jsx, jsxs } from 'react/jsx-runtime'
import { Fragment, useEffect, useRef, useState } from 'react'

const ID = 'wechat-skin'
const STYLE_ID = 'wechat-skin-style'

// ============================================================================
// Settings model
// ============================================================================
// me  — the human side. name defaults to "我", avatar to the green "我" tile.
// ai  — the agent side. name/avatar default to the REAL agent identity of the
//       focused session (profiles.list / profiles.get_asset).
const DEFAULT_SETTINGS = {
  enabled: false,
  width: 85, // bubble max-width percent
  showTimestamps: true, // per-message HH:MM:SS under bubbles
  showTokens: true,     // session model + token badge in the statusbar
  me: { name: '我', avatar: null },
  // Per-agent overrides. byAgent[normalizedProfile] = { follow, name, avatar }.
  //   follow: true  → show the LIVE agent (name/avatar ignored)
  //   follow: false → show the manual name/avatar set for THAT agent
  // Any profile without an entry defaults to follow:true.
  ai: { byAgent: {} }
}

function loadSettings(storage) {
  const raw = storage.get('settings', null)
  if (raw) {
    const width = Number(raw.width)
    return {
      ...DEFAULT_SETTINGS,
      ...raw,
      width: Number.isFinite(width) && width >= 40 && width <= 95 ? width : DEFAULT_SETTINGS.width,
      showTimestamps: raw.showTimestamps !== false,
      showTokens: raw.showTokens !== false,
      me: { ...DEFAULT_SETTINGS.me, ...(raw.me || {}) },
      ai: normalizeAi(raw.ai, DEFAULT_SETTINGS.ai)
    }
  }
  // legacy single-boolean storage from v1
  const legacy = storage.get('enabled', null)
  return legacy === null ? { ...DEFAULT_SETTINGS } : { ...DEFAULT_SETTINGS, enabled: !!legacy }
}

// Coerce the ai config for any shape (legacy single { follow, name, avatar },
// or the new { byAgent } map). Keeps only valid per-profile entries.
function normalizeAi(raw, dflt) {
  const fallback = { ...dflt }
  if (!raw || typeof raw !== 'object') return fallback
  if (Array.isArray(raw.byAgent)) return fallback

  // New shape: { byAgent: {...} }
  if (raw.byAgent && typeof raw.byAgent === 'object') {
    const byAgent = {}
    for (const [key, val] of Object.entries(raw.byAgent)) {
      byAgent[key] = {
        follow: val?.follow !== false,
        name: typeof val?.name === 'string' ? val.name : '',
        avatar: typeof val?.avatar === 'string' && val.avatar ? val.avatar : null
      }
    }
    return { byAgent }
  }

  // Legacy single-agent shape: { follow, name, avatar } → apply to profile 'default'
  const entry = {
    follow: raw.follow !== false,
    name: typeof raw.name === 'string' ? raw.name : '',
    avatar: typeof raw.avatar === 'string' && raw.avatar ? raw.avatar : null
  }
  return { byAgent: { default: entry } }
}

function saveSettings(storage, settings) {
  storage.set('settings', settings)
  storage.remove('enabled')
}

// ============================================================================
// Agent identity (default avatar + name for the assistant side)
// ============================================================================
// Resolve which PROFILE owns the chat the user is looking at. Prefer the
// connection-qualified owner (matches hermes-bots); fall back to the profile
// ladder for older desktops.
function focusedOwnerProfile() {
  const owner = host.state.focusedSessionOwner?.get?.()
  const name = String(owner?.profile || '').trim()
  if (name) return name
  return String(
    host.state.focusedSessionProfile?.get?.() || host.state.profile?.get?.() || 'default'
  ).trim() || 'default'
}

function normalizeProfile(p) {
  return String(p || '').trim().toLowerCase()
}

async function resolveAgentIdentity(profileName) {
  const profile = String(profileName || focusedOwnerProfile()).trim() || 'default'
  const profileKey = normalizeProfile(profile)

  let name = null
  let avatar = null

  try {
    const list = await host.request('profiles.list', {})
    const row = (Array.isArray(list?.profiles) ? list.profiles : []).find(p => normalizeProfile(p?.name) === profileKey)
    name = String(row?.title || row?.name || '').trim() || null
    if (row?.has_avatar) {
      try {
        const asset = await host.request('profiles.get_asset', { name: row?.name || profile, asset: 'avatar' })
        if (asset?.found && typeof asset.data === 'string') avatar = asset.data
      } catch {
        /* older gateway — default avatar stays */
      }
    }
  } catch {
    /* profiles unavailable — fall back below */
  }

  return { name: name || profile || 'Hermes', avatar }
}

// ============================================================================
// Avatar upload helper — read a file, downscale to ≤160px, PNG data URL
// ============================================================================
function fileToAvatarDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('read failed'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('decode failed'))
      img.onload = () => {
        const MAX = 160
        const scale = Math.min(1, MAX / Math.max(img.width, img.height))
        const w = Math.max(1, Math.round(img.width * scale))
        const h = Math.max(1, Math.round(img.height * scale))
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          reject(new Error('canvas unavailable'))
          return
        }
        ctx.drawImage(img, 0, 0, w, h)
        try {
          resolve(canvas.toDataURL('image/png'))
        } catch (e) {
          reject(e)
        }
      }
      img.src = String(reader.result)
    }
    reader.readAsDataURL(file)
  })
}

// ============================================================================
// The WeChat skin CSS — built from current settings so avatar images, glyphs
// and names are injected as CSS custom properties (content-injection safe).
// ============================================================================
function cssStr(s) {
  // JSON.stringify gives a quoted, escapes-handled string literal — safe in `content:`.
  return JSON.stringify(s || '')
}

function buildCss(settings, agent, profileKey) {
  const bubbleW = `${settings.width}%`
  // Timestamp styling is opt-in via the settings toggle.
  // LAYOUT GOAL: timestamps only live on the line UNDER the bubble. Any stamp
  // rendered INSIDE message content (tool runs, part-level) is reduced to the
  // copy tag alone; the stamp outside the content container (the bubble-bottom
  // line) shows "HH:MM:SS [→ HH:MM:SS] ⧉复制" in one inline row.
  const tsCss = settings.showTimestamps
    ? `
/* ---- base: hide raw millis text everywhere, keep inline layout ---- */
[data-slot="timeline-timestamp"] {
  display: inline-flex !important;
  align-items: center;
  gap: 0.25em;
  font-size: 0 !important;   /* raw ".123ms" label invisible */
  flex-wrap: wrap;
}
[data-slot="timeline-timestamp"] time[datetime] {
  display: inline !important;
}
[data-slot="timeline-timestamp"] time[datetime]::before {
  content: var(--wechat-ts, "");
  font-size: 0.625rem;
  line-height: 1.4;
  color: #b0b0b0;
  letter-spacing: 0.02em;
}
[data-slot="timeline-timestamp"] time[datetime]:not(:first-child)::before {
  content: "→ " var(--wechat-ts, "");
}

/* ---- copy tag on every stamp (both inside content and under bubble) ---- */
[data-slot="timeline-timestamp"] time[datetime]:first-child {
  cursor: pointer;
  font-size: 0 !important;
}
[data-slot="timeline-timestamp"] time[datetime]:first-child::after {
  content: "⧉ 复制";
  font-size: 0.625rem;
  line-height: 1.4;
  color: #9aa0a6;
  letter-spacing: 0.02em;
  margin-left: 0.4em;
  padding: 0 0.3em;
  border: 1px solid #e0e0e0;
  border-radius: 3px;
  background: rgba(0,0,0,0.03);
  transition: background 0.15s;
}
[data-slot="timeline-timestamp"] time[datetime]:first-child:hover::after {
  background: rgba(0,0,0,0.08);
  color: #333;
}

/* ---- stamps INSIDE the bubble content: time hidden, copy tag only ---- */
[data-slot="aui_assistant-message-content"] [data-slot="timeline-timestamp"] time[datetime]::before,
.composer-human-message [data-slot="timeline-timestamp"] time[datetime]::before,
[data-slot="aui_assistant-message-content"] [data-slot="timeline-timestamp"] time[datetime]:not(:first-child)::before {
  content: none !important;
}
[data-slot="aui_assistant-message-content"] [data-slot="timeline-timestamp"] time[datetime]:not(:first-child),
.composer-human-message [data-slot="timeline-timestamp"] time[datetime]:not(:first-child) {
  display: none !important;
}
`
    : `
/* Toggle off → no timestamps at all. */
[data-slot="timeline-timestamp"] { display: none !important; }
`
  const meName = cssStr(settings.me.name || '我')
  const meGlyph = settings.me.avatar ? '""' : cssStr(settings.me.name || '我')
  const meAv = settings.me.avatar ? `url("${settings.me.avatar}")` : 'none'

  // Per-agent AI config: default follow (show live agent); only use manual
  // name/avatar when that agent has follow=false.
  const cfg = settings.ai?.byAgent?.[profileKey]
  const follow = cfg ? cfg.follow !== false : true
  const displayName = follow ? agent.name : (cfg.name || agent.name) || 'Hermes'
  const aiName = cssStr(displayName)
  const aiAvatarFinal = follow ? agent.avatar : (cfg.avatar || agent.avatar)
  const aiGlyph = aiAvatarFinal ? '""' : cssStr((displayName || 'H').charAt(0) || 'H')
  const aiAv = aiAvatarFinal ? `url("${aiAvatarFinal}")` : 'none'

  return `
/* =====================================================================
   Shared: strip the sticky / negative-margin / own-background that make a
   user message "pin" to the top of the scroller, and let every message be
   an anchored box whose avatar + name sit in the reserved side gutter.
   ===================================================================== */
[data-role="user"],
[data-role="assistant"] {
  position: relative !important;   /* kills the user sticky */
  width: 100% !important;
  max-width: 100% !important;
  min-width: 0 !important;
  overflow: visible !important;
  margin: 0 !important;
  background: transparent !important;
}

/* Turn off Hermes' "clamp long user messages to ~2 lines + bottom fade".
   Without this the last line of a long prompt is masked/faded and the bubble
   is clamped, which is exactly the "long message last line fades out" bug. */
.sticky-human-clamp {
  max-height: none !important;
  overflow: visible !important;
  cursor: default !important;
}
.sticky-human-clamp[data-clamped='true'] {
  -webkit-mask-image: none !important;
  mask-image: none !important;
}

/* =====================================================================
   USER  (right side)
   ===================================================================== */
[data-role="user"] {
  align-self: flex-end !important;
  /* padding-top reserves space for the small name label so it never overlaps
     the previous message ("first line occluded" bug). */
  padding: 22px 64px 14px 16px !important;   /* 64px right gutter = avatar */
}

/* avatar — green, right gutter, below the name */
[data-role="user"]::after {
  content: ${meGlyph};
  position: absolute;
  right: 10px;
  top: 26px;
  width: 40px;
  height: 40px;
  border-radius: 6px;
  background-color: #07C160;
  background-image: ${meAv};
  background-size: cover;
  background-position: center;
  color: #fff;
  font-size: 15px;
  font-weight: 600;
  line-height: 40px;
  text-align: center;
  box-shadow: 0 1px 2px rgba(0,0,0,.12);
}

/* name — small grey, right-aligned, sits in the reserved top padding (no bg) */
[data-role="user"]::before {
  content: ${meName};
  position: absolute;
  right: 10px;
  top: 4px;
  width: 40px;
  font-size: 11px;
  line-height: 1.2;
  color: #999;
  text-align: center;
  background: transparent !important;
  border: none !important;
}

/* bubble — green, capped width, pushed to the right. Do NOT touch the
   bubble's display (it is a flex-col); only its alignment + surface.
   width:auto keeps SHORT messages narrow; max-width caps LONG ones. */
[data-role="user"] .composer-human-message {
  margin-left: auto !important;
  max-width: ${bubbleW} !important;
  width: auto !important;
  background: #95EC69 !important;
  border: 1px solid #86d75c !important;
  border-radius: 8px !important;
  box-shadow: none !important;
  overflow: visible !important;
}

/* small tail pointing right toward the avatar */
[data-role="user"] .composer-human-message::after {
  content: "";
  position: absolute;
  right: -7px;
  top: 14px;
  border: 6px solid transparent;
  border-left-color: #95EC69;
  border-right: 0;
}

/* =====================================================================
   USER attachments (images/files) — rendered as a SIBLING of the bubble,
   outside the [data-role] subtree, so target with the sibling selector.
   ===================================================================== */
[data-role="user"] + div:not([data-role]) {
  display: flex !important;
  flex-wrap: wrap !important;
  justify-content: flex-end !important;
  align-self: flex-end !important;
  width: auto !important;
  max-width: ${bubbleW} !important;
  margin: 4px 0 0 0 !important;
  gap: 6px !important;
}
[data-role="user"] + div:not([data-role]) > * {
  border-radius: 8px !important;
  border: 1px solid #86d75c !important;
  background: #95EC69 !important;
  box-shadow: 0 1px 2px rgba(0,0,0,.06) !important;
  max-width: 100% !important;
  height: auto !important;
}

/* =====================================================================
   ASSISTANT  (left side)
   ===================================================================== */
[data-role="assistant"] {
  align-self: flex-start !important;
  padding: 22px 16px 14px 64px !important;   /* 64px left gutter = avatar */
}

/* avatar — left gutter, below the name */
[data-role="assistant"]::before {
  content: ${aiGlyph};
  position: absolute;
  left: 10px;
  top: 26px;
  width: 40px;
  height: 40px;
  border-radius: 6px;
  background-color: #576B95;
  background-image: ${aiAv};
  background-size: cover;
  background-position: center;
  color: #fff;
  font-size: 15px;
  font-weight: 600;
  line-height: 40px;
  text-align: center;
  box-shadow: 0 1px 2px rgba(0,0,0,.12);
}

/* name — small grey, left-aligned, in the reserved top padding (no bg) */
[data-role="assistant"]::after {
  content: ${aiName};
  position: absolute;
  left: 10px;
  top: 4px;
  width: 40px;
  font-size: 11px;
  line-height: 1.2;
  color: #999;
  text-align: center;
  white-space: nowrap;
  background: transparent !important;
  border: none !important;
}

/* bubble — white, capped width (same adaptive width as the user bubble) */
[data-role="assistant"] [data-slot="aui_assistant-message-content"] {
  margin-right: auto !important;
  max-width: ${bubbleW} !important;
  width: auto !important;
  background: #fff !important;
  border: 1px solid #e6e6e6 !important;
  border-radius: 8px !important;
  padding: 8px 12px !important;
  box-shadow: 0 1px 2px rgba(0,0,0,.06) !important;
  overflow: visible !important;
}

/* small tail pointing left toward the avatar */
[data-role="assistant"] [data-slot="aui_assistant-message-content"]::after {
  content: "";
  position: absolute;
  left: -7px;
  top: 14px;
  border: 6px solid transparent;
  border-right-color: #fff;
  border-left: 0;
}

/* =====================================================================
   Message meta line. Hermes renders the built-in timeline timestamp as
   [data-slot="timeline-timestamp"] > time[datetime] with MILLIS in the
   label (source-hardcoded fractionalSecondDigits: 3). We hide the raw
   text and re-render a trimmed HH:MM:SS from the --wechat-ts custom
   property that the plugin's READ-ONLY observer writes per element.
   Injected ONLY when settings.showTimestamps is on.
   ===================================================================== */
${tsCss}


/* Hide the default "Message from ..." notes we replace. */
[data-slot="aui_agent-message-note"] { display: none !important; }
`
}

// ============================================================================
// Style injection helpers
// ============================================================================
function applyWeChatSkin(settings, agent, profileKey) {
  const existing = document.getElementById(STYLE_ID)
  if (existing) existing.remove()
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = buildCss(settings, agent, profileKey)
  document.head.appendChild(style)
}

function removeWeChatSkin() {
  const el = document.getElementById(STYLE_ID)
  if (el) el.remove()
}

function isWeChatSkinOn() {
  return !!document.getElementById(STYLE_ID)
}

// ============================================================================
// READ-ONLY timestamp normalizer. Hermes hardcodes millis into the timestamp
// label (fractionalSecondDigits: 3 in thread/timestamp.ts). We READ each
// rendered <time datetime="...">, format it as HH:MM:SS and write it to a CSS
// custom property ON THE SAME ELEMENT. We never create/move/remove React
// nodes, so React's reconciler is untouched — this cannot crash sessions.
// ============================================================================
let tsObserver = null
const TS_SLOT = 'data-wechat-ts'

function pad2(n) {
  return n < 10 ? '0' + n : String(n)
}

function normalizeTimestampEl(el) {
  const iso = el.getAttribute('datetime')
  const date = iso ? new Date(iso) : null
  const label =
    date && !Number.isNaN(date.getTime())
      ? `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
      : ''
  // Idempotent: re-set on every sweep so reused nodes with a NEW datetime
  // (virtualized rows, streaming) always carry the current value.
  el.setAttribute(TS_SLOT, '')
  el.style.setProperty('--wechat-ts', JSON.stringify(label))
}

function ensureTimestampObserver(enabled) {
  if (!enabled) {
    if (tsObserver) {
      tsObserver.disconnect()
      tsObserver = null
    }
    return
  }

  // Sweep whatever is already on screen right now, then keep watching.
  const sweep = () => {
    document.querySelectorAll('time[datetime]').forEach(normalizeTimestampEl)
  }
  sweep()

  if (tsObserver) return

  tsObserver = new MutationObserver(sweep)
  tsObserver.observe(document.body, { childList: true, subtree: true })
}

// ============================================================================
// COPY tag click handling — delegated, read-only.
// The "⧉ 复制" tag is drawn by CSS on the timestamp's <time> element; a click
// lands on that element and bubbles to this single document listener. We
// locate the owning message bubble, read its TEXT (never touching the DOM),
// and write it to the clipboard. No nodes are created or moved, so React is
// never disturbed.
// ============================================================================
let copyListener = null

function messageBubbleText(target) {
  // Walk up from the clicked <time> to the message root, then down into the
  // bubble. assistant → [data-slot="aui_assistant-message-content"];
  // user → .composer-human-message.
  const root = target.closest('[data-role="assistant"], [data-role="user"]')
  if (!root) return null
  const bubble = root.querySelector('[data-slot="aui_assistant-message-content"], .composer-human-message')
  return bubble ? bubble.innerText.trim() : null
}

function ensureCopyListener(enabled) {
  if (!enabled) {
    if (copyListener) {
      document.removeEventListener('click', copyListener, true)
      copyListener = null
    }
    return
  }
  if (copyListener) return

  copyListener = event => {
    const time = event.target.closest?.('time[datetime]')
    if (!time) return
    const text = messageBubbleText(time)
    if (!text) return
    event.preventDefault()
    event.stopPropagation()
    const ok = () => host.notify({ kind: 'info', message: '已复制消息内容' })
    const fail = () => host.notify({ kind: 'error', message: '复制失败' })
    navigator.clipboard?.writeText(text).then(ok).catch(() => {
      try {
        const ta = document.createElement('textarea')
        ta.value = text
        ta.style.position = 'fixed'
        ta.style.opacity = '0'
        document.body.appendChild(ta)
        ta.select()
        document.execCommand('copy')
        ta.remove()
        ok()
      } catch {
        fail()
      }
    })
  }
  document.addEventListener('click', copyListener, true)
}

// ============================================================================
// Settings dialog — right-click the chip to open
// ============================================================================
// For the AGENT side: reads that agent's config (byAgent[profileKey]) and, on
// upload/rename, writes to it AND flips follow to false (so this agent stops
// tracking the live agent and keeps the manual look). 'me' side keeps the old
// flat behavior.
function AvatarPickerRow({ side, settings, agent, profileKey, onChange }) {
  const fileRef = useRef(null)
  const isMe = side === 'me'
  const cfg = isMe ? null : settings.ai?.byAgent?.[profileKey]
  const follow = isMe ? false : cfg ? cfg.follow !== false : true

  const avatar = isMe ? settings.me.avatar : cfg?.avatar || null
  const name = isMe ? settings.me.name : cfg?.name || ''
  const defaultAvatar = isMe ? null : agent.avatar
  const glyph = (name || (isMe ? '我' : agent.name) || 'H').slice(0, 1) || 'H'

  const setAgentEntry = updater => {
    const prev = settings.ai?.byAgent?.[profileKey] || { follow: true, name: '', avatar: null }
    onChange({
      ...settings,
      ai: { ...settings.ai, byAgent: { ...settings.ai.byAgent, [profileKey]: { ...prev, follow: false, ...updater() } } }
    })
  }

  const pick = async event => {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      const dataUrl = await fileToAvatarDataUrl(file)
      if (isMe) {
        onChange({ ...settings, me: { ...settings.me, avatar: dataUrl } })
      } else {
        setAgentEntry(() => ({ avatar: dataUrl }))
      }
      haptic('tap')
    } catch {
      host.notify({ kind: 'error', message: '头像读取失败，请换一张图片' })
    }
  }

  const clear = () => {
    if (isMe) {
      onChange({ ...settings, me: { ...settings.me, avatar: null } })
    } else {
      setAgentEntry(() => ({ avatar: null, follow: true }))
    }
  }

  const preview = avatar || (isMe ? null : (follow ? defaultAvatar : null))

  return jsxs('div', {
    className: 'flex items-center gap-3',
    children: [
      jsx('div', {
        className: 'grid size-12 shrink-0 place-items-center overflow-hidden rounded-md text-sm font-semibold text-white shadow-sm',
        style: {
          backgroundColor: isMe ? '#07C160' : '#576B95',
          backgroundImage: preview ? `url("${preview}")` : undefined,
          backgroundSize: 'cover',
          backgroundPosition: 'center'
        },
        children: preview ? null : glyph
      }),
      jsxs('div', {
        className: 'flex flex-col gap-1.5',
        children: [
          jsx('input', { type: 'file', accept: 'image/*', className: 'hidden', ref: fileRef, onChange: pick }),
          jsxs('div', {
            className: 'flex items-center gap-2',
            children: [
              jsx(Button, {
                size: 'sm',
                variant: 'outline',
                onClick: () => fileRef.current?.click(),
                children: '上传头像'
              }),
              (avatar || (!isMe && defaultAvatar)) &&
                jsx(Button, {
                  size: 'sm',
                  variant: 'ghost',
                  onClick: clear,
                  children: avatar ? '移除' : '用默认头像'
                })
            ]
          }),
          jsx('div', {
            className: 'text-xs text-(--ui-text-tertiary)',
            children: isMe ? '你是绿色头像' : follow ? '跟随当前 Agent 的头像' : '此 Agent 使用自定义头像'
          })
        ]
      })
    ]
  })
}

function SettingsDialog({ open, settings, agent, profileKey, onClose, onSave }) {
  const [draft, setDraft] = useState(settings)

  useEffect(() => {
    if (open) setDraft(settings)
  }, [open, settings])

  const submit = () => {
    onSave(draft)
    onClose()
  }

  return jsx(Dialog, {
    open,
    onOpenChange: value => !value && onClose(),
    children: jsxs(DialogContent, {
      className: 'max-w-sm',
      children: [
        jsxs(DialogHeader, {
          children: [
            jsx(DialogTitle, { children: '微信风设置' }),
            jsx('div', { className: 'text-xs text-(--ui-text-tertiary)', children: '设置双方头像、名字与气泡宽度（保存在本机）' })
          ]
        }),
        jsxs('div', {
          className: 'grid gap-5 py-1',
          children: [
            jsxs('div', {
              className: 'grid gap-1.5',
              children: [
                jsx('div', { className: 'text-sm font-medium', children: '我' }),
                jsx(AvatarPickerRow, { side: 'me', settings: draft, agent, onChange: setDraft }),
                jsx(Input, {
                  placeholder: '我的名字',
                  value: draft.me.name || '我',
                  onChange: event => setDraft({ ...draft, me: { ...draft.me, name: event.target.value } })
                })
              ]
            }),
            jsxs('div', {
              className: 'grid gap-1.5',
              children: [
                jsxs('div', {
                  className: 'flex items-center gap-2',
                  children: [
                    jsx('div', { className: 'text-sm font-medium', children: 'Agent' }),
                    jsx(Switch, {
                      checked: (draft.ai?.byAgent?.[profileKey]?.follow ?? true) !== false,
                      onCheckedChange: value => {
                        const prev = draft.ai?.byAgent?.[profileKey] || { follow: true, name: '', avatar: null }
                        setDraft({
                          ...draft,
                          ai: { ...draft.ai, byAgent: { ...draft.ai.byAgent, [profileKey]: { ...prev, follow: value } } }
                        })
                      }
                    }),
                    jsx('span', {
                      className: 'text-xs text-(--ui-text-tertiary)',
                      children: '当前 Agent 自定义'
                    })
                  ]
                }),
                jsx('div', {
                  className: 'text-xs text-(--ui-text-tertiary)',
                  children: '开启后此 Agent 使用自定义头像和名字；关闭则跟随其真实身份'
                }),
                jsx(AvatarPickerRow, { side: 'ai', settings: draft, agent, profileKey, onChange: setDraft }),
                jsx(Input, {
                  placeholder: agent.name || 'Agent 的名字',
                  value: (draft.ai?.byAgent?.[profileKey]?.follow ?? true) !== false ? agent.name || '' : draft.ai?.byAgent?.[profileKey]?.name || '',
                  disabled: (draft.ai?.byAgent?.[profileKey]?.follow ?? true) !== false,
                  onChange: event => {
                    const prev = draft.ai?.byAgent?.[profileKey] || { follow: true, name: '', avatar: null }
                    setDraft({
                      ...draft,
                      ai: { ...draft.ai, byAgent: { ...draft.ai.byAgent, [profileKey]: { ...prev, follow: false, name: event.target.value } } }
                    })
                  }
                })
              ]
            }),
            jsxs('div', {
              className: 'grid gap-1.5',
              children: [
                jsx('div', { className: 'text-sm font-medium', children: '气泡最大宽度' }),
                jsxs('div', {
                  className: 'flex items-center gap-3',
                  children: [
                    jsx('input', {
                      type: 'range',
                      min: 40,
                      max: 95,
                      step: 1,
                      className: 'min-w-0 flex-1 accent-[var(--ui-accent)]',
                      value: draft.width ?? 85,
                      onChange: event => setDraft({ ...draft, width: Number(event.target.value) })
                    }),
                    jsx('span', {
                      className: 'w-10 shrink-0 text-right text-sm tabular-nums text-(--ui-text-secondary)',
                      children: `${draft.width ?? 85}%`
                    })
                  ]
                }),
                jsx('div', {
                  className: 'text-xs text-(--ui-text-tertiary)',
                  children: '拖动调节长消息气泡的最大宽度，短消息仍自动收窄'
                })
              ]
            }),
            jsxs('div', {
              className: 'grid gap-2',
              children: [
                jsx('div', { className: 'text-sm font-medium', children: '显示' }),
                jsxs('div', {
                  className: 'flex items-center gap-2',
                  children: [
                    jsx(Switch, {
                      checked: draft.showTimestamps !== false,
                      onCheckedChange: value => setDraft({ ...draft, showTimestamps: value })
                    }),
                    jsx('span', { className: 'text-sm', children: '显示时间戳' }),
                    jsx('span', {
                      className: 'text-xs text-(--ui-text-tertiary)',
                      children: '（气泡下方 HH:MM:SS）'
                    })
                  ]
                }),
                jsxs('div', {
                  className: 'flex items-center gap-2',
                  children: [
                    jsx(Switch, {
                      checked: draft.showTokens !== false,
                      onCheckedChange: value => setDraft({ ...draft, showTokens: value })
                    }),
                    jsx('span', { className: 'text-sm', children: '显示词元消耗' }),
                    jsx('span', {
                      className: 'text-xs text-(--ui-text-tertiary)',
                      children: '（右下角状态栏：当前模型 + 会话 Tokens）'
                    })
                  ]
                })
              ]
            })
          ]
        }),
        jsxs(DialogFooter, {
          children: [
            jsx(Button, { variant: 'ghost', onClick: onClose, children: '取消' }),
            jsx(Button, { onClick: submit, children: '保存' })
          ]
        })
      ]
    })
  })
}

// ============================================================================
// Toggle chip (statusbar, bottom-right)
// ============================================================================
// ============================================================================
// Session meta badge (statusbar): current model + focused-session tokens.
// Pure reactive SDK atoms — no DOM mutation, zero crash risk.
// ============================================================================
function SessionMetaBadge() {
  const model = useValue(host.state.model)
  const usage = useValue(host.state.focusedUsage)
  const used = usage?.context_used
  const max = usage?.context_max

  const fmtK = n => (Number.isFinite(n) ? (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n)) : null)

  return jsx(Tip, {
    label: '当前会话模型与上下文用量',
    children: jsxs('span', {
      className: 'inline-flex h-full items-center gap-1 px-2 text-[0.6875rem] tabular-nums text-(--ui-text-tertiary)',
      children: [
        model ? jsx('span', { children: model }) : null,
        Number.isFinite(used) && Number.isFinite(max) && max > 0
          ? jsxs('span', { children: ['· ', fmtK(used), '/', fmtK(max), ' tok'] })
          : Number.isFinite(used)
            ? jsxs('span', { children: ['· ', fmtK(used), ' tok'] })
            : null
      ]
    })
  })
}

function WeChatToggle({ storage }) {
  const [settings, setSettings] = useState(() => loadSettings(storage))
  const [agent, setAgent] = useState({ name: 'Hermes', avatar: null })
  const [dialogOpen, setDialogOpen] = useState(false)

  // Which agent is the user actually talking to? THREE reactive sources, in
  // priority order:
  //   1. focusedSessionOwner  — connection-qualified owner of the focused chat
  //   2. focusedSessionProfile — compatibility ladder for older desktops
  //   3. profile              — the gateway's ACTIVE profile. Clicking a bot's
  //      avatar in the bottom-left profile rail calls selectProfile(name) →
  //      ensureGatewayProfile(name), which flips THIS atom. Without it, a
  //      switch performed via the rail (with no focused-session handoff yet)
  //      would keep resolving the previous agent.
  const ownerProfile = useValue(host.state.focusedSessionOwner)?.profile
  const focusedProfile = useValue(host.state.focusedSessionProfile)
  const gatewayProfile = useValue(host.state.profile)
  const currentProfile = String(ownerProfile || focusedProfile || gatewayProfile || 'default').trim() || 'default'

  // Re-resolve the agent's identity whenever the focused profile changes.
  useEffect(() => {
    let alive = true
    resolveAgentIdentity(currentProfile).then(id => {
      if (alive) setAgent(id)
    })
    return () => {
      alive = false
    }
  }, [currentProfile])

  // apply the skin whenever settings OR agent identity change
  useEffect(() => {
    if (settings.enabled) {
      applyWeChatSkin(settings, agent, normalizeProfile(currentProfile))
      ensureTimestampObserver(settings.showTimestamps !== false)
      ensureCopyListener(settings.showTimestamps !== false)
    } else {
      removeWeChatSkin()
      ensureTimestampObserver(false)
      ensureCopyListener(false)
    }
  }, [settings, agent, currentProfile])

  // When the user turns the timestamp toggle ON, ALSO flip the backend config
  // of the CURRENT profile (so its gateway renders timeline stamps wherever
  // the UI goes; other profiles were pre-opened via hermes config set CLI).
  useEffect(() => {
    if (settings.enabled && settings.showTimestamps !== false) {
      host
        .request('config.set', { key: 'display.timestamps', value: 'true' })
        .catch(() => undefined)
    }
  }, [settings.enabled, settings.showTimestamps])

  const persist = next => {
    setSettings(next)
    saveSettings(storage, next)
  }

  const toggle = () => {
    haptic('tap')
    persist({ ...settings, enabled: !settings.enabled })
  }

  const openSettings = event => {
    event.preventDefault()
    event.stopPropagation()
    haptic('tap')
    setDialogOpen(true)
  }

  const saveDialog = next => {
    persist(next)
    // when enabling from settings, keep the chip's active state in sync
    if (!next.enabled) {
      persist({ ...next, enabled: true })
    }
  }

  return jsxs(Fragment, {
    children: [
      // session meta badge: current model + focused-session token usage
      settings.enabled && settings.showTokens !== false &&
        jsx(SessionMetaBadge, {}),
      jsx(Tip, {
        label: settings.enabled ? '微信风已开启 — 右键打开设置' : '点击切换微信风界面，右键打开设置',
        children: jsx('button', {
          type: 'button',
          onClick: toggle,
          onContextMenu: openSettings,
          className: cn(
            'inline-flex h-full items-center gap-1 px-2 text-[0.6875rem] transition-colors',
            settings.enabled
              ? 'text-(--ui-accent) font-semibold'
              : 'text-(--ui-text-quaternary) hover:bg-(--chrome-action-hover) hover:text-foreground'
          ),
          title: settings.enabled ? '微信风已开启（右键：设置）' : '切换为微信风界面（右键：设置）',
          children: jsxs('span', {
            className: 'flex items-center gap-1',
            children: [
              jsx('span', { className: 'text-[0.8125rem]', children: '💬' }),
              jsx('span', { children: '微信风' })
            ]
          })
        })
      }),
      jsx(SettingsDialog, {
        open: dialogOpen,
        settings,
        agent,
        profileKey: normalizeProfile(currentProfile),
        onClose: () => setDialogOpen(false),
        onSave: saveDialog
      })
    ]
  })
}

// ============================================================================
// Plugin export
// ============================================================================

export default {
  id: ID,
  name: '微信风界面风格',
  defaultEnabled: true,
  register(ctx) {
    const Chip = () => jsx(WeChatToggle, { storage: ctx.storage })
    ctx.register({
      id: 'chip',
      area: 'statusBar.right',
      order: 95,
      render: () => jsx(Chip, {})
    })

    ctx.register({
      id: 'palette',
      area: 'palette',
      data: {
        id: 'wechat-skin.toggle',
        label: '切换微信风界面风格',
        description: '在微信风与默认界面之间切换',
        run: () => {
          if (isWeChatSkinOn()) {
            removeWeChatSkin()
            ctx.storage.set('settings', { ...(ctx.storage.get('settings', null) || {}), enabled: false })
            host.notify({ kind: 'info', message: '已恢复默认界面（微信风已关闭）' })
          } else {
            const s = ctx.storage.get('settings', null) || { ...DEFAULT_SETTINGS }
            ctx.storage.set('settings', { ...s, enabled: true })
            const profile = host.state.focusedSessionProfile?.get?.() || host.state.profile?.get?.()
            void resolveAgentIdentity(profile).then(id => {
              applyWeChatSkin({ ...s, enabled: true }, id, normalizeProfile(profile || 'default'))
            })
            host.notify({ kind: 'info', message: '已切换为微信风界面' })
          }
        }
      }
    })
  }
}