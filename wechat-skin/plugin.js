/**
 * WeChat-style Chat Skin for Hermes Desktop
 *
 * One click on the "💬 微信风" toggle (bottom statusbar chip) switches the CURRENT
 * chat thread to a WeChat look:
 *   - your messages on the RIGHT (green bubble, avatar + name on the right)
 *   - assistant messages on the LEFT  (white bubble, avatar + name on the left)
 * RIGHT-CLICK the chip to open settings: pick avatars (upload an image or use
 * the agent's own avatar) and names for both sides.
 * Click again to restore the default Hermes look.
 *
 * Pure CSS injection + reactive settings. The plugin owns a settings object
 * (ctx.storage) and appends/removes one <style id="wechat-skin"> tag. Never
 * touches app source, so Hermes updates are safe.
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
// ai  — the agent side. name/avatar default to the REAL agent identity
//       (profiles.list / profiles.get_asset), falling back to "Hermes"/"H".
const DEFAULT_SETTINGS = {
  enabled: false,
  width: 85, // bubble max-width percent
  me: { name: '我', avatar: null },
  ai: { name: null, avatar: null } // null = use agent defaults
}

function loadSettings(storage) {
  const raw = storage.get('settings', null)
  if (raw) {
    const width = Number(raw.width)
    return {
      ...DEFAULT_SETTINGS,
      ...raw,
      width: Number.isFinite(width) && width >= 40 && width <= 95 ? width : DEFAULT_SETTINGS.width,
      me: { ...DEFAULT_SETTINGS.me, ...(raw.me || {}) },
      ai: { ...DEFAULT_SETTINGS.ai, ...(raw.ai || {}) }
    }
  }
  // legacy single-boolean storage from v1
  const legacy = storage.get('enabled', null)
  return legacy === null ? { ...DEFAULT_SETTINGS } : { ...DEFAULT_SETTINGS, enabled: !!legacy }
}

function saveSettings(storage, settings) {
  storage.set('settings', settings)
  storage.remove('enabled')
}

// ============================================================================
// Agent identity (default avatar + name for the assistant side)
// ============================================================================
async function resolveAgentIdentity(profileName) {
  const profile =
    String(profileName || host.state.focusedSessionProfile?.get?.() || host.state.profile?.get?.() || 'default').trim() ||
    'default'

  let name = null
  let avatar = null

  try {
    const list = await host.request('profiles.list', {})
    const row = (Array.isArray(list?.profiles) ? list.profiles : []).find(p => p?.name === profile)
    name = String(row?.title || row?.name || '').trim() || null
    if (row?.has_avatar) {
      try {
        const asset = await host.request('profiles.get_asset', { name: profile, asset: 'avatar' })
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

/** Fetch { profileName -> { title, avatar } } for EVERY profile, so the session
 *  list can show each row's owning agent avatar. Cheap idempotent cache. */
const avatarCache = { at: 0, map: null }
async function getAllProfileAvatars() {
  const now = Date.now()
  if (avatarCache.map && now - avatarCache.at < 60_000) return avatarCache.map
  try {
    const list = await host.request('profiles.list', {})
    const rows = Array.isArray(list?.profiles) ? list.profiles : []
    const map = {}
    await Promise.all(
      rows.map(async row => {
        const name = String(row?.name || '').trim()
        if (!name) return
        let avatar = null
        if (row?.has_avatar) {
          try {
            const asset = await host.request('profiles.get_asset', { name, asset: 'avatar' })
            if (asset?.found && typeof asset.data === 'string') avatar = asset.data
          } catch {
            /* skip */
          }
        }
        map[name] = { title: String(row?.title || row?.name || name).trim(), avatar }
      })
    )
    avatarCache.map = map
    avatarCache.at = now
    return map
  } catch {
    return {}
  }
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

function buildCss(settings, agent) {
  const bubbleW = `${settings.width}%`
  const meName = cssStr(settings.me.name || '我')
  const meGlyph = settings.me.avatar ? '""' : cssStr(settings.me.name || '我')
  const meAv = settings.me.avatar ? `url("${settings.me.avatar}")` : 'none'

  const aiName = cssStr(settings.ai.name || agent.name || 'Hermes')
  // AI-side avatar: user-set wins; otherwise fall back to the agent's own.
  const aiAvatarFinal = settings.ai.avatar || agent.avatar
  const aiGlyph = aiAvatarFinal ? '""' : cssStr((agent.name || 'H').slice(0, 1).toUpperCase())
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

/* =====================================================================
   USER  (right side)
   ===================================================================== */
[data-role="user"] {
  align-self: flex-end !important;
  padding: 4px 64px 14px 16px !important;   /* right gutter = avatar+name */
}

/* avatar — right gutter, top-aligned with the first bubble line */
[data-role="user"]::after {
  content: ${meGlyph};
  position: absolute;
  right: 10px;
  top: 6px;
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

/* name — small grey, above the avatar */
[data-role="user"]::before {
  content: ${meName};
  position: absolute;
  right: 10px;
  top: -8px;
  width: 40px;
  font-size: 11px;
  line-height: 1.2;
  color: #999;
  text-align: center;
}

/* bubble — green, capped width, pushed to the right. Do NOT touch the
   bubble's display (it is a flex-col); only its alignment + surface.
   width:auto keeps SHORT messages narrow; max-widith caps LONG ones. */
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
  padding: 4px 16px 14px 64px !important;   /* left gutter = avatar+name */
}

/* avatar — left gutter */
[data-role="assistant"]::before {
  content: ${aiGlyph};
  position: absolute;
  left: 10px;
  top: 6px;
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

/* name — small grey, above the avatar */
[data-role="assistant"]::after {
  content: ${aiName};
  position: absolute;
  left: 10px;
  top: -8px;
  width: 40px;
  font-size: 11px;
  line-height: 1.2;
  color: #999;
  text-align: center;
  white-space: nowrap;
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

/* Hide the default "Message from ..." notes we replace. */
[data-slot="aui_agent-message-note"] { display: none !important; }

/* =====================================================================
   Session-list row agent avatars (injected by the plugin)
   ===================================================================== */
img.wechat-skin-avatar {
  display: inline-block;
  width: 18px;
  height: 18px;
  border-radius: 50%;
  object-fit: cover;
  vertical-align: middle;
  margin-right: 6px;
  flex: 0 0 auto;
}
`
}

// ============================================================================
// Style injection helpers
// ============================================================================
function applyWeChatSkin(settings, agent) {
  const existing = document.getElementById(STYLE_ID)
  if (existing) existing.remove()
  const style = document.createElement('style')
  style.id = STYLE_ID
  style.textContent = buildCss(settings, agent)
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
// Settings dialog — right-click the chip to open
// ============================================================================
function AvatarPickerRow({ side, settings, agent, onChange }) {
  const fileRef = useRef(null)
  const isMe = side === 'me'
  const avatar = isMe ? settings.me.avatar : settings.ai.avatar
  const name = isMe ? settings.me.name : settings.ai.name
  const defaultAvatar = isMe ? null : agent.avatar
  const glyph = isMe ? (name || '我').slice(0, 1) : (name || agent.name || 'H').slice(0, 1)

  const pick = async event => {
    const file = event.target.files?.[0]
    if (!file) return
    try {
      const dataUrl = await fileToAvatarDataUrl(file)
      onChange({ ...settings, [side]: { ...settings[side], avatar: dataUrl } })
      haptic('tap')
    } catch {
      host.notify({ kind: 'error', message: '头像读取失败，请换一张图片' })
    }
  }

  const clear = () => onChange({ ...settings, [side]: { ...settings[side], avatar: null } })

  const preview = avatar || (isMe ? null : defaultAvatar)

  return jsxs('div', {
    className: 'flex items-center gap-3',
    children: [
      // avatar preview (40px, same style as the chat)
      jsx('div', {
        className: 'size-12 shrink-0 overflow-hidden rounded-md text-center text-sm font-semibold text-white shadow-sm',
        style: {
          backgroundColor: isMe ? '#07C160' : '#576B95',
          backgroundImage: preview ? `url("${preview}")` : undefined,
          backgroundSize: 'cover',
          backgroundPosition: 'center',
          lineHeight: '3rem'
        },
        children: preview ? undefined : glyph
      }),
      jsxs('div', {
        className: 'flex flex-col gap-1.5',
        children: [
          jsx('input', {
            type: 'file',
            accept: 'image/*',
            className: 'hidden',
            ref: fileRef,
            onChange: pick
          }),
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
          jsx('div', { className: 'text-xs text-(--ui-text-tertiary)', children: isMe ? '你是绿色头像' : 'Agent 是蓝色头像' })
        ]
      })
    ]
  })
}

function SettingsDialog({ open, settings, agent, onClose, onSave }) {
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
                jsx('div', { className: 'text-sm font-medium', children: 'Agent' }),
                jsx(AvatarPickerRow, { side: 'ai', settings: draft, agent, onChange: setDraft }),
                jsx(Input, {
                  placeholder: agent.name || 'Agent 的名字',
                  value: draft.ai.name || '',
                  onChange: event => setDraft({ ...draft, ai: { ...draft.ai, name: event.target.value } })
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

/** Inject the owning agent's avatar into every session-list row (title prefix).
 *  Browser DOM mutation — Hermes re-renders rows on scroll/virtualize, so we
 *  watch the right sidebar container and add a small <img> before each title. */
let sessionListObserver = null
function ensureSessionListAvatars(enabled, profileMap) {
  if (!enabled || !profileMap) return
  if (sessionListObserver) return

  const AV_SLOT = 'data-wechat-agent-avatar'
  const inject = () => {
    // A session row is any SidebarRowShell whose label text follows an icon
    // lead. We key on the known row class `group row-hover relative`.
    document.querySelectorAll('[data-row-actions]').forEach(row => {
      if (row.closest(`[${AV_SLOT}]`)) return
      const shell = row.closest('.group.row-hover') || row.parentElement
      if (!shell) return
      // Find the profile for this row. Hermes renders a ProfileTag chip inside
      // the trailing actions for non-default profiles; default rows are the
      // most common case and map to 'default'. Prefer a data attribute if the
      // row exposes one; otherwise infer from the ProfileTag text.
      let profile = 'default'
      const tag = shell.querySelector('.profile-tag, [data-profile]')
      const tagText = tag?.getAttribute('data-profile') || tag?.textContent?.trim()
      if (tagText) profile = tagText

      const info = profileMap[profile]
      const img = document.createElement('img')
      img.src = info?.avatar || ''
      img.alt = info?.title || profile
      img.title = info?.title || profile
      img.className = 'wechat-skin-avatar'
      img.setAttribute(AV_SLOT, '')
      // Insert into the lead column, before the first code-identifier glyph.
      const lead = shell.querySelector('.size-full.place-items-center') || shell.firstElementChild
      if (lead && lead.parentElement && lead.parentElement === shell) {
        shell.setAttribute(AV_SLOT, '')
        lead.replaceWith(img)
      }
    })
  }
  inject()
  const target = document.querySelector('.sidebar') || document.querySelector('[data-sidebar]') || document.body
  sessionListObserver = new MutationObserver(() => inject())
  sessionListObserver.observe(target, { childList: true, subtree: true })
}

function undoSessionListAvatars() {
  if (sessionListObserver) {
    sessionListObserver.disconnect()
    sessionListObserver = null
  }
  document.querySelectorAll('[data-wechat-agent-avatar]').forEach(img => img.remove())
}

function WeChatToggle({ storage }) {
  const [settings, setSettings] = useState(() => loadSettings(storage))
  const [agent, setAgent] = useState({ name: 'Hermes', avatar: null })
  const [dialogOpen, setDialogOpen] = useState(false)
  // Reactive: which profile OWNS the focused chat. Follows tab/tile focus, so
  // switching chats between different agents re-resolves the assistant side.
  const focusedProfile = useValue(host.state.focusedSessionProfile)

  // Re-resolve the agent's identity whenever the focused profile changes.
  useEffect(() => {
    let alive = true
    resolveAgentIdentity(focusedProfile).then(id => {
      if (alive) setAgent(id)
    })
    return () => {
      alive = false
    }
  }, [focusedProfile])

  // Fetch all profile avatars once for the session list, then inject them.
  useEffect(() => {
    let alive = true
    getAllProfileAvatars().then(map => {
      if (!alive) return
      ensureSessionListAvatars(settings.enabled, map)
    })
    return () => {
      alive = false
    }
  }, [settings.enabled])

  // apply the skin whenever settings OR agent identity change
  useEffect(() => {
    if (settings.enabled) applyWeChatSkin(settings, agent)
    else {
      removeWeChatSkin()
      undoSessionListAvatars()
    }
  }, [settings, agent])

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
              : 'text-(--ui-text-tertiary) hover:bg-(--chrome-action-hover) hover:text-foreground'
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
            applyWeChatSkin({ ...s, enabled: true }, { name: 'Hermes', avatar: null })
            host.notify({ kind: 'info', message: '已切换为微信风界面' })
          }
        }
      }
    })
  }
}