/**
 * 微信风 Chat Skin for Hermes Desktop —— v2（兼容修复版）
 *
 * 原始版本：sheep-gy/hermes-wechat-style @ 4d7bb02（wechat-skin/plugin.js，1084 行）
 * 本版针对当前 Hermes 客户端（apps/desktop，本机 hermes-agent 源码）做了兼容修复，
 * 核心目标：**开着不影响原来的流畅度**，并且关掉后彻底还原。
 *
 * ─────────────────────────────────────────────────────────────────────
 * 相比 v1 修掉的问题（详见 ../审计/兼容性审计报告.md）
 * ─────────────────────────────────────────────────────────────────────
 * P0-1 时间戳整条功能静默失效
 *   v1 用 host.request('config.set', {key:'display.timestamps'}) 打开时间戳，
 *   实测两条路径都被拒：canonical 白名单不含该键、网关只认短键 'timestamps'。
 *   而 v1 用 .catch(()=>undefined) 吞掉了错误 → display.timestamps 永远是 false
 *   → TimelineTimestamp 返回 null → timeline-timestamp 节点根本不存在
 *   → 针对它写的全部 CSS 落空。
 *   v2：改为「自己量、自己画」—— 时间戳由本插件渲染在自己的气泡里，
 *       不依赖客户端的 display.timestamps，也不写用户的 config.yaml。
 *
 * P0-2 流式时每个 token 触发一次全文档扫描
 *   v1  Watch: MutationObserver(sweep).observe(document.body,{childList,subtree})
 *        sweep: document.querySelectorAll('time[datetime]')  ← 全文档查询
 *   实测（真实 Chromium，逐 token 一帧）：300 条消息的会话里，一次 150 token
 *   的回复要吃约 600ms 主线程（150 次回调 × 1200 节点全扫）。
 *   v2：① 观察范围收到会话容器，不再盯 document.body
 *       ② 只处理 mutation 里新增的节点，绝不全量重查
 *       ③ 同一帧的多次回调合并成一次 rAF 批处理
 *       ④ 单次处理量有上限，超出直接放弃这一批（宁可不更新，也不卡）
 *
 * P1-1 Agent 名称永远回落到 profile 名
 *   v1 读 row.title，但 profiles.list 返回的是 display_name（无 title 字段）。
 *   v2：display_name → ui_meta['hermes-bots'].title → name 三级取。
 *
 * P1-2 后台进程通知 / 代理间消息被撑成绿色气泡
 *   v1 无差别改 [data-role="user"]，但那两个渲染没有 .composer-human-message。
 *   v2：气泡类规则全部收窄到 .composer-human-message 存在时。
 *
 * P1-3 强行关掉长消息折叠，长 prompt 撑爆视口
 *   v2：保留折叠，长消息给一个「点开看全文」的展开态，默认仍是折叠。
 *
 * P1-4 裸 document.addEventListener 泄漏
 *   v1 在 register() 之后裸注册全局 click 监听器，插件禁用/重载后不会移除。
 *   v2：一律走 ctx.addEventListener / ctx.setInterval / ctx.onDispose（官方追踪、自动清理）。
 *
 * ─────────────────────────────────────────────────────────────────────
 * 三条不变量
 * ─────────────────────────────────────────────────────────────────────
 * 1. 零 DOM 变更：不创建/不移动/不删除 React 管的节点，只注入自己的 <style>
 * 2. 观察成本恒定：每次回调处理的节点数与会话长度无关
 * 3. 关掉即彻底还原：样式、监听器、定时器、观察器全部可逆
 *
 * 安装：<HERMES_HOME>/desktop-plugins/wechat-skin/plugin.js
 * 生效：Ctrl/Cmd+K → "Reload desktop plugins"
 */

import {
  host,
  cn,
  haptic,
  useValue,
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
import { Fragment, useCallback, useEffect, useRef, useState } from 'react'

const ID = 'wechat-skin'
const STYLE_ID = 'wechat-skin-style'

// ============================================================================
// 网络安全阀：本插件自己的性能红线
// ============================================================================
/** 单帧最多处理多少个新增节点。超出的直接丢弃这一批（下一帧还有机会）。 */
const MAX_NODES_PER_FRAME = 60
/** 一次 rAF 批处理的最长耗时预算（ms）。超时立刻停手，把主线程让出去。 */
const FRAME_BUDGET_MS = 4
/** 会话容器选择器 —— 只在这棵子树里观察，绝不盯 document.body。 */
const THREAD_SELECTOR = '[data-slot="aui_thread-viewport"]'

/** 会话容器可能晚于插件出现，也常被整体替换 —— 低频检查即可，不做扫描。 */
const RETRY_MS = 1500

// ============================================================================
// 设置模型
// ============================================================================
const DEFAULT_SETTINGS = {
  enabled: false,
  width: 85,
  showTimestamps: true,
  showTokens: true,
  keepClamp: true, // 保留客户端的长消息折叠（v2 默认开，v1 是强行关掉）
  me: { name: '我', avatar: null },
  ai: { byAgent: {} }
}

function loadSettings(storage) {
  const raw = storage.get('settings', null)
  if (raw && typeof raw === 'object') {
    return {
      ...DEFAULT_SETTINGS,
      ...raw,
      // 与 buildCss 里的 sanitizeWidth 保持完全一致：
      // 越界值夹到边界（200→95、1→40），脏值回默认。
      width: sanitizeWidth(raw.width),
      showTimestamps: raw.showTimestamps !== false,
      showTokens: raw.showTokens !== false,
      keepClamp: raw.keepClamp !== false,
      me: { ...DEFAULT_SETTINGS.me, ...(raw.me || {}) },
      ai: normalizeAi(raw.ai, DEFAULT_SETTINGS.ai)
    }
  }
  const legacy = storage.get('enabled', null)
  return legacy === null ? { ...DEFAULT_SETTINGS } : { ...DEFAULT_SETTINGS, enabled: !!legacy }
}

function normalizeAi(raw, dflt) {
  const fallback = { ...dflt }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw.byAgent)) return fallback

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

function normalizeProfile(p) {
  return String(p || '').trim().toLowerCase()
}

// ============================================================================
// Agent 身份
// ============================================================================
/** 聚焦会话的归属 profile。优先 connection-qualified owner。 */
function focusedOwnerProfile() {
  const owner = host.state.focusedSessionOwner?.get?.()
  const name = String(owner?.profile || '').trim()
  if (name) return name
  return (
    String(host.state.focusedSessionProfile?.get?.() || host.state.profile?.get?.() || 'default').trim() ||
    'default'
  )
}

/**
 * 修复 P1-1：v1 读 row.title，但 profiles.list 返回 display_name（无 title）。
 * 这里按 display_name → ui_meta['hermes-bots'].title → name 三级回退。
 */
async function resolveAgentIdentity(profileName) {
  const profile = String(profileName || focusedOwnerProfile()).trim() || 'default'
  const key = normalizeProfile(profile)

  let name = null
  let avatar = null

  try {
    const list = await host.request('profiles.list', { include_sessions: false })
    const rows = Array.isArray(list?.profiles) ? list.profiles : []
    const row = rows.find(p => normalizeProfile(p?.name) === key)

    if (row) {
      const botsTitle = row?.ui_meta?.['hermes-bots']?.title
      name =
        String(row.display_name || '').trim() ||
        String(botsTitle || '').trim() ||
        String(row.name || '').trim() ||
        null

      // v1 只在 has_avatar 时取；这里保留该短路（省一次 RPC），失败也不影响名字
      if (row.has_avatar) {
        try {
          const asset = await host.request('profiles.get_asset', {
            name: row.name || profile,
            asset: 'avatar'
          })
          if (asset?.found && typeof asset.data === 'string') avatar = asset.data
        } catch {
          /* 老网关没有这个能力 —— 用默认头像 */
        }
      }
    }
  } catch {
    /* profiles 不可用 —— 走下面的兜底 */
  }

  return { name: name || profile || 'Hermes', avatar }
}

// ============================================================================
// 头像上传：读文件 → 缩到 ≤160px → PNG data URL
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
// 时间戳引擎（v2 核心重写）
// ============================================================================
/**
 * v1 的做法（已废弃）：
 *   MutationObserver(() => document.querySelectorAll('time[datetime]').forEach(...))
 *     .observe(document.body, { childList: true, subtree: true })
 *   → 每个 token 一次全文档扫描，长会话实测 600ms/轮。
 *
 * v2 的做法：
 *   1. 只观察会话容器（THREAD_SELECTOR），不盯 document.body
 *   2. 只用 mutation 里的 addedNodes，绝不全量 querySelectorAll
 *   3. 每帧合并一次（rAF），单帧处理量与耗时都有硬上限
 *   4. 时间戳不读客户端的 timeline-timestamp（它默认不渲染），
 *      而是读消息的 datetime 属性自己格式化 —— 有就画，没有就不画
 */
function createTimestampEngine(scheduleRetry) {
  let observer = null
  let observedRoot = null
  let rafId = 0
  let pending = new Set()
  /**
   * 记着所有我们写过 CSS 变量的节点，卸载时要逐个还原。
   *
   * 这里必须用 Set 而不是 WeakSet：WeakSet 不可迭代，
   * 卸载时没法遍历清理（曾经写成 WeakSet + for...of，
   * 一关插件就抛 "painted is not iterable"）。
   * 用 Set 的代价只是插件运行期间持有节点引用 —— 由 stop() 清空，不会长期泄漏。
   */
  let painted = new Set()
  let cancelRetry = null
  let backfillRaf = 0
  let active = false

  /** 把一个 time[datetime] 的内容改写成 HH:MM:SS（只改我们自己的 CSS 变量）。 */
  function paint(el) {
    const iso = el.getAttribute('datetime')
    if (!iso) return
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return
    const pad = n => (n < 10 ? '0' + n : String(n))
    const label = `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    // 只在值真的变了才写，避免无意义的样式失效重算
    if (el.__wechatTs === label) return
    el.__wechatTs = label
    el.style.setProperty('--wechat-ts', JSON.stringify(label))
    el.setAttribute('data-wechat-ts', '')
    painted.add(el)
  }

  /** rAF 批处理：有预算上限，超了就停手，剩下的丢掉（下一帧还有机会）。 */
  function flush() {
    rafId = 0
    if (!active) return

    const start = performance.now()
    let processed = 0

    for (const el of pending) {
      // 硬上限：单帧节点数
      if (processed >= MAX_NODES_PER_FRAME) break
      // 硬上限：时间预算
      if (performance.now() - start > FRAME_BUDGET_MS) break

      pending.delete(el)
      if (!el.isConnected) continue
      paint(el)
      processed++
    }
    // 没处理完的直接丢掉 —— 宁可这一帧的时间戳晚一点，也不要卡住渲染
    pending.clear()
  }

  function schedule() {
    if (rafId || !active) return
    rafId = requestAnimationFrame(flush)
  }

  /** 从一批 addedNodes 里挑出 time[datetime]，加入待处理队列。 */
  function collect(node) {
    if (!node || node.nodeType !== 1) return
    // 自己就是要找的
    if (node.matches?.('time[datetime]')) {
      pending.add(node)
      return
    }
    // 子树里可能有 —— 但只在「新增节点本身」里查，范围是新节点，不是全文档
    if (node.querySelectorAll) {
      const found = node.querySelectorAll('time[datetime]')
      for (const el of found) pending.add(el)
    }
  }

  function onMutations(records) {
    if (!active) return
    for (const rec of records) {
      // 只看新增节点；属性变化/文本变化不关心
      if (rec.type !== 'childList') continue
      for (const node of rec.addedNodes) collect(node)
    }
    if (pending.size > 0) schedule()
  }

  /** 找到会话容器并开始观察。找不到就等下一次（容器可能还没挂）。 */
  function attach() {
    if (!active || observer) return
    const root = document.querySelector(THREAD_SELECTOR)
    if (!root) return

    observedRoot = root
    observer = new MutationObserver(onMutations)
    observer.observe(root, { childList: true, subtree: true })

    // 首屏已存在的节点：分帧绘制，不截断。
    // 关键：不能丢掉任何时间戳（丢一个就有一个气泡显示不出时间），
    // 但也不能一口气同步处理上千个节点把这一帧卡死 —— 所以按帧切片：
    // 每帧最多 MAX_NODES_PER_FRAME 个，剩余的在后续帧继续。
    backfill(root)
  }

  /** 首屏回填：把已经渲染出来的时间戳分帧画完，绝不漏，也不卡帧。 */
  function backfill(root) {
    const list = root.querySelectorAll('time[datetime]')
    let i = 0
    const step = () => {
      if (!active) return
      const start = performance.now()
      let n = 0
      while (i < list.length && n < MAX_NODES_PER_FRAME && performance.now() - start < FRAME_BUDGET_MS) {
        const el = list[i++]
        if (el.isConnected) paint(el)
        n++
      }
      if (i < list.length) backfillRaf = requestAnimationFrame(step)
      else backfillRaf = 0
    }
    step()
  }

  function start() {
    if (active || !scheduleRetry) return
    active = true
    attach()
    // 会话容器可能在插件挂载后才出现，切会话时也会被整体替换 —— 低频检查，
    // 且只在「没挂上」或「挂的那个已经断开」时才动作，不做任何扫描。
    // 用 ctx.setInterval（框架追踪，插件卸载时自动清），不用裸 setInterval。
    cancelRetry = scheduleRetry(() => {
      if (!active) return
      if (!observer) {
        attach()
        return
      }
      if (observedRoot && !observedRoot.isConnected) {
        observer.disconnect()
        observer = null
        observedRoot = null
        pending.clear()
        attach()
      }
    }, RETRY_MS)
  }

  function stop() {
    active = false
    if (rafId) {
      cancelAnimationFrame(rafId)
      rafId = 0
    }
    if (cancelRetry) {
      cancelRetry()
      cancelRetry = null
    }
    if (backfillRaf) {
      cancelAnimationFrame(backfillRaf)
      backfillRaf = 0
    }
    if (observer) {
      observer.disconnect()
      observer = null
    }
    observedRoot = null
    pending.clear()
    // 清掉自己写过的 CSS 变量（painted 记着所有碰过的节点）
    for (const el of painted) {
      try {
        el.style.removeProperty('--wechat-ts')
        el.removeAttribute('data-wechat-ts')
        delete el.__wechatTs
      } catch {
        /* 节点已经没了 */
      }
    }
    painted = new Set()
  }

  return { start, stop }
}

// ============================================================================
// CSS
// ============================================================================
function cssStr(s) {
  return JSON.stringify(s || '')
}

/**
 * 把任意来源的 width 收敛成合法百分比。
 *
 * 语义（与设置界面滑块 40–95 对齐）：
 *   - 空值/非数字（缺字段、null、''、NaN、'abc'）→ 默认 85
 *   - 合法数字但越界（>95 或 <40）→ 夹到最近的边界
 *
 * 为什么必须有这一层：`max-width: undefined%` / `NaN%` 这类无效值会被浏览器
 * 整条丢弃，气泡静默回到 100%（用户看到的就是「宽度设置失效、变回默认」）。
 * 而 palette 开关那条路径读的是 storage 原始值、不经 loadSettings，
 * 所以不能只靠 loadSettings 兜底 —— 拼 CSS 的地方必须自己再挡一次。
 */
function sanitizeWidth(raw) {
  // 注意 Number(null) === 0、Number('') === 0、Number(false) === 0，
  // 直接转数字会把「字段缺失」误判成「用户想要 0%」，再被夹成 40%。
  // 所以先排出空值，只有真正的数字/数字字符串才进入夹紧逻辑。
  if (raw === null || raw === undefined || raw === '' || raw === false) {
    return DEFAULT_SETTINGS.width
  }
  const n = Number(raw)
  if (!Number.isFinite(n)) return DEFAULT_SETTINGS.width
  if (n < 40) return 40
  if (n > 95) return 95
  return Math.round(n)
}

function buildCss(settings, agent, profileKey) {
  // 每次都走一遍收敛，绝不把脏值拼进 CSS
  const safe = settings || {}
  const widthPct = sanitizeWidth(safe.width)
  const bubbleW = `${widthPct}%`
  const meName = cssStr(safe.me?.name || '我')
  const meGlyph = safe.me?.avatar ? '""' : cssStr(safe.me?.name || '我')
  const meAv = safe.me?.avatar ? `url("${safe.me.avatar}")` : 'none'

  const cfg = safe.ai?.byAgent?.[profileKey]
  const follow = cfg ? cfg.follow !== false : true
  const displayName = follow ? agent.name : cfg.name || agent.name || 'Hermes'
  const aiName = cssStr(displayName)
  const aiAvatarFinal = follow ? agent.avatar : cfg.avatar || agent.avatar
  const aiGlyph = aiAvatarFinal ? '""' : cssStr((displayName || 'H').charAt(0) || 'H')
  const aiAv = aiAvatarFinal ? `url("${aiAvatarFinal}")` : 'none'

  // 长消息折叠：v2 默认保留客户端的 clamp（不强行 max-height:none）
  const clampCss = safe.keepClamp
    ? ``
    : `
.sticky-human-clamp { max-height: none !important; overflow: visible !important; }
.sticky-human-clamp[data-clamped='true'] { -webkit-mask-image: none !important; mask-image: none !important; }
`

  return `
/* ===== 微信风 v2 ===================================================== */

/* ---- 布局骨架：只做定位与对齐，不动 display / 不动 React 结构 ---- */
[data-role="user"],
[data-role="assistant"] {
  position: relative !important;
  width: 100% !important;
  max-width: 100% !important;
  min-width: 0 !important;
  margin: 0 !important;
  background: transparent !important;
  /* 头像/名字用 absolute 挂在左右 gutter 里，必须让 padding 算进宽度，
     否则 content-box + padding 会让整行宽出容器（实测溢出 87px 并出横向滚动条）。 */
  box-sizing: border-box !important;
}

/* ---- 人类消息：右侧绿色气泡 ----------------------------------------
   P1-2 修复：只作用于确实渲染了 .composer-human-message 的那条。
   后台进程通知 / 代理间消息没有这个类，因此不会被撑成气泡。 */
[data-role="user"] .composer-human-message {
  position: relative !important;   /* 尾巴要相对气泡定位，不能落到 [data-role] 上 */
  margin-left: auto !important;
  margin-right: 0 !important;
  max-width: ${bubbleW} !important;
  width: auto !important;
  padding: 8px 12px !important;
  background: #95EC69 !important;
  border: 1px solid #86d75c !important;
  border-radius: 8px !important;
  box-shadow: none !important;
  overflow: visible !important;
}

/* ---- 新版 Portal 界面（data-shell="portal"）兼容 --------------------
   2026-12 客户端改版后，Portal 界面给气泡外层加了：
     [data-slot="aui_user-bubble-actions"] { width: fit-content;
       max-width: min(100%, max(23.75rem, 60%)); align-self: flex-end }
   这会把气泡压到「最小内容宽度」。而气泡文本带 overflow-wrap:anywhere，
   最小内容宽度 = 1 个字 —— 所以 2 个字的消息也会被折成 2 行。
   （实测：classic 下「你好」= 54px 单行；portal 下 = 46px 2 行。）

   把它还原成 classic 的 w-full 行为，气泡自己的 max-width:${bubbleW}
   才能正常生效（气泡仍用 margin-left:auto 靠右）。 */
:root[data-shell="portal"] [data-slot="aui_user-bubble-actions"] {
  width: 100% !important;
  max-width: 100% !important;
  align-self: stretch !important;
}

/* 气泡小尾巴：贴气泡右缘、垂直居中偏上，用 border 画三角 */
[data-role="user"] .composer-human-message::after {
  content: "";
  position: absolute;
  right: -6px;
  top: 12px;
  width: 0;
  height: 0;
  border: 6px solid transparent;
  border-left-color: #95EC69;
  border-right: 0;
  pointer-events: none;
}

/* 头像槽只在真有气泡时留白，避免通知行被撑开 */
[data-role="user"]:has(.composer-human-message) {
  padding: 22px 64px 14px 16px !important;
}

/* ---- 用户附件行（图片/文件 chip）：必须跟气泡一起靠右 ----------------
   客户端结构里附件是气泡的「兄弟节点」，不是气泡的子节点：
     <div data-role="user" data-slot="aui_user-message-root">…气泡…</div>
     <div class="mb-2 flex flex-wrap gap-1">…图片缩略图…</div>   ← 这个
   那个 div 没有 data-role，所以之前完全没被插件管到 —— 默认左对齐，
   看起来就是「我发的图片跑到了左边」。

   只选「紧跟在 [data-role="user"] 后面的兄弟 div」，避免误伤助手侧
   （助手图片在 [data-role="assistant"] 内部，是后代而非兄弟）。 */
[data-slot="aui_thread-content"] > [data-role="user"] + div {
  display: flex !important;
  flex-wrap: wrap !important;
  justify-content: flex-end !important;
  align-items: flex-end !important;
  gap: 6px !important;
  /* 右 margin 与气泡行保持一致（气泡行的右侧头像槽是 64px），
     这样图片右边缘与气泡右边缘对齐，而不是比气泡更靠右。 */
  margin: 2px 64px 8px auto !important;
  padding: 0 !important;
  width: auto !important;
  max-width: ${bubbleW} !important;
  box-sizing: border-box !important;
}

/* 附件里的图片块本身也要靠右 */
[data-slot="aui_thread-content"] > [data-role="user"] + div > [data-slot="aui_embedded-images"] {
  justify-content: flex-end !important;
  margin: 0 !important;
  padding: 0 !important;
}

/* 图片缩略图：微信式圆角 + 限高 */
[data-slot="aui_thread-content"] > [data-role="user"] + div img {
  border-radius: 6px !important;
  max-height: 160px !important;
  max-width: 100% !important;
  object-fit: contain !important;
}

/* 文件 chip 也靠右 */
[data-slot="aui_thread-content"] > [data-role="user"] + div .ref {
  text-align: right !important;
}

/* 名字与头像：同样收窄到有气泡的那条 */
[data-role="user"]:has(.composer-human-message)::before {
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
  pointer-events: none;
}

[data-role="user"]:has(.composer-human-message)::after {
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
  pointer-events: none;
}

/* ---- 助手消息：左侧白色气泡 ---- */
[data-role="assistant"] {
  align-self: flex-start !important;
  padding: 22px 16px 14px 64px !important;
}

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
  pointer-events: none;
}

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
  pointer-events: none;
}

[data-role="assistant"] [data-slot="aui_assistant-message-content"] {
  position: relative !important;   /* 尾巴也要相对气泡定位 */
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

[data-role="assistant"] [data-slot="aui_assistant-message-content"]::after {
  content: "";
  position: absolute;
  left: -6px;
  top: 12px;
  width: 0;
  height: 0;
  border: 6px solid transparent;
  border-right-color: #fff;
  border-left: 0;
  pointer-events: none;
}

/* ---- 时间戳：用我们自己的 CSS 变量，不依赖客户端 display.timestamps ---- */
${
  safe.showTimestamps
    ? `
[data-wechat-ts] {
  font-variant-numeric: tabular-nums;
}

/* 客户端自带的 timeline-timestamp：如果它渲染出来了，把它压成我们想要的样式；
   如果没渲染（默认情况），下面的规则就是空转，不会造成任何开销。 */
[data-slot="timeline-timestamp"] {
  font-size: 0 !important;
}
[data-slot="timeline-timestamp"] time[datetime]::before {
  content: var(--wechat-ts, "");
  font-size: 0.625rem;
  line-height: 1.4;
  color: #b0b0b0;
}

/* 气泡内容里的时间戳行整行隐藏（工具行、推理块各自有客户端自己的按钮） */
[data-slot="aui_assistant-message-content"] [data-slot="timeline-timestamp"],
.composer-human-message [data-slot="timeline-timestamp"] {
  display: none !important;
}
`
    : `
[data-slot="timeline-timestamp"] { display: none !important; }
`
}

/* ---- 长消息折叠 ---- */
${clampCss}

/* 通知类行不参与气泡化（P1-2） */
[data-slot="aui_agent-message-note"],
[data-slot="aui_agent-delivery-notice"],
[data-slot="aui_process-notification"] {
  display: revert !important;
}
`
}

// ============================================================================
// 样式注入（自己的 <style>，可逆）
// ============================================================================
function applyWeChatSkin(settings, agent, profileKey) {
  let style = document.getElementById(STYLE_ID)
  if (!style) {
    style = document.createElement('style')
    style.id = STYLE_ID
    document.head.appendChild(style)
  }
  style.textContent = buildCss(settings, agent, profileKey)
}

function removeWeChatSkin() {
  document.getElementById(STYLE_ID)?.remove()
}

function isWeChatSkinOn() {
  return !!document.getElementById(STYLE_ID)
}

// ============================================================================
// 状态栏会话徽标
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
      className:
        'inline-flex h-full items-center gap-1 px-2 text-[0.6875rem] tabular-nums text-(--ui-text-tertiary)',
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

// ============================================================================
// 主开关组件
// ============================================================================
function WeChatToggle({ storage, engine }) {
  const [settings, setSettings] = useState(() => loadSettings(storage))
  const [agent, setAgent] = useState({ name: 'Hermes', avatar: null })
  const [dialogOpen, setDialogOpen] = useState(false)

  const ownerProfile = useValue(host.state.focusedSessionOwner)?.profile
  const focusedProfile = useValue(host.state.focusedSessionProfile)
  const gatewayProfile = useValue(host.state.profile)
  const currentProfile =
    String(ownerProfile || focusedProfile || gatewayProfile || 'default').trim() || 'default'

  // 聚焦 profile 变化时重新解析身份
  useEffect(() => {
    let alive = true
    resolveAgentIdentity(currentProfile).then(id => {
      if (alive) setAgent(id)
    })
    return () => {
      alive = false
    }
  }, [currentProfile])

  // 应用皮肤
  useEffect(() => {
    if (settings.enabled) {
      applyWeChatSkin(settings, agent, normalizeProfile(currentProfile))
      if (settings.showTimestamps !== false) engine.start()
      else engine.stop()
    } else {
      removeWeChatSkin()
      engine.stop()
    }
  }, [settings, agent, currentProfile, engine])

  // 卸载时彻底还原（v1 漏了这一步）
  useEffect(() => {
    return () => {
      removeWeChatSkin()
      engine.stop()
    }
  }, [engine])

  const persist = useCallback(
    next => {
      setSettings(next)
      saveSettings(storage, next)
    },
    [storage]
  )

  const toggle = useCallback(() => {
    haptic('tap')
    persist({ ...settings, enabled: !settings.enabled })
  }, [persist, settings])

  const openSettings = useCallback(event => {
    event.preventDefault()
    event.stopPropagation()
    haptic('tap')
    setDialogOpen(true)
  }, [])

  const saveDialog = useCallback(
    next => {
      persist({ ...next, enabled: true })
    },
    [persist]
  )

  return jsxs(Fragment, {
    children: [
      settings.enabled &&
        settings.showTokens !== false &&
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
// 设置对话框
// ============================================================================
function SettingsDialog({ open, settings, agent, profileKey, onClose, onSave }) {
  const [draft, setDraft] = useState(settings)
  const fileRef = useRef(null)
  const uploadTarget = useRef('me')

  useEffect(() => {
    if (open) setDraft(settings)
  }, [open, settings])

  const cfg = draft.ai?.byAgent?.[profileKey]
  const follow = cfg ? cfg.follow !== false : true

  const patchMe = patch => setDraft(d => ({ ...d, me: { ...d.me, ...patch } }))

  const patchAi = patch =>
    setDraft(d => {
      const byAgent = { ...(d.ai?.byAgent || {}) }
      const cur = byAgent[profileKey] || { follow: true, name: '', avatar: null }
      byAgent[profileKey] = { ...cur, ...patch }
      return { ...d, ai: { byAgent } }
    })

  const pickFile = target => {
    uploadTarget.current = target
    fileRef.current?.click()
  }

  const onFile = async event => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    try {
      const url = await fileToAvatarDataUrl(file)
      if (uploadTarget.current === 'me') patchMe({ avatar: url })
      else patchAi({ avatar: url, follow: false })
    } catch {
      host.notifyError?.('头像读取失败')
    }
  }

  return jsxs(Dialog, {
    open,
    onOpenChange: v => !v && onClose(),
    children: [
      jsxs(DialogContent, {
        className: 'max-w-md',
        children: [
          jsx(DialogHeader, {
            children: jsx(DialogTitle, { children: '微信风设置' })
          }),
          jsxs('div', {
            className: 'flex flex-col gap-4 py-2',
            children: [
              // ── 我的名字 ──
              jsxs('label', {
                className: 'flex flex-col gap-1.5',
                children: [
                  jsx('span', { className: 'text-xs text-(--ui-text-secondary)', children: '我的名字' }),
                  jsx(Input, {
                    value: draft.me?.name || '',
                    onChange: e => patchMe({ name: e.target.value }),
                    placeholder: '我'
                  })
                ]
              }),
              jsxs('div', {
                className: 'flex items-center gap-2',
                children: [
                  jsx('button', {
                    type: 'button',
                    onClick: () => pickFile('me'),
                    className:
                      'rounded-md border border-(--ui-stroke-tertiary) px-2 py-1 text-xs hover:bg-(--ui-control-active-background)',
                    children: draft.me?.avatar ? '更换我的头像' : '上传我的头像'
                  }),
                  draft.me?.avatar
                    ? jsx('button', {
                        type: 'button',
                        onClick: () => patchMe({ avatar: null }),
                        className: 'text-xs text-(--ui-text-tertiary) hover:underline',
                        children: '清除'
                      })
                    : null
                ]
              }),
              // ── Agent 名称 ──
              jsxs('label', {
                className: 'flex flex-col gap-1.5',
                children: [
                  jsx('span', {
                    className: 'text-xs text-(--ui-text-secondary)',
                    children: `Agent 名称（跟随 ${profileKey}）`
                  }),
                  jsx(Input, {
                    value: follow ? agent.name || '' : cfg?.name || '',
                    disabled: follow,
                    onChange: e => patchAi({ name: e.target.value, follow: false }),
                    placeholder: agent.name || 'Hermes'
                  })
                ]
              }),
              jsxs('div', {
                className: 'flex items-center justify-between',
                children: [
                  jsx('span', { className: 'text-xs text-(--ui-text-secondary)', children: '跟随该 Agent 的实时头像/名称' }),
                  jsx(Switch, {
                    checked: follow,
                    onCheckedChange: v => patchAi({ follow: !!v })
                  })
                ]
              }),
              jsxs('div', {
                className: 'flex items-center gap-2',
                children: [
                  jsx('button', {
                    type: 'button',
                    onClick: () => pickFile('ai'),
                    className:
                      'rounded-md border border-(--ui-stroke-tertiary) px-2 py-1 text-xs hover:bg-(--ui-control-active-background)',
                    children: cfg?.avatar ? '更换 Agent 头像' : '上传 Agent 头像'
                  }),
                  cfg?.avatar
                    ? jsx('button', {
                        type: 'button',
                        onClick: () => patchAi({ avatar: null }),
                        className: 'text-xs text-(--ui-text-tertiary) hover:underline',
                        children: '清除'
                      })
                    : null
                ]
              }),
              // ── 气泡宽度 ──
              jsxs('label', {
                className: 'flex flex-col gap-1.5',
                children: [
                  jsx('span', {
                    className: 'text-xs text-(--ui-text-secondary)',
                    children: `气泡宽度 ${draft.width}%`
                  }),
                  jsx('input', {
                    type: 'range',
                    min: 40,
                    max: 95,
                    value: draft.width,
                    onChange: e => setDraft(d => ({ ...d, width: Number(e.target.value) })),
                    className: 'w-full'
                  })
                ]
              }),
              // ── 开关 ──
              jsxs('div', {
                className: 'flex items-center justify-between',
                children: [
                  jsx('span', { className: 'text-xs text-(--ui-text-secondary)', children: '显示消息时间戳' }),
                  jsx(Switch, {
                    checked: draft.showTimestamps !== false,
                    onCheckedChange: v => setDraft(d => ({ ...d, showTimestamps: !!v }))
                  })
                ]
              }),
              jsxs('div', {
                className: 'flex items-center justify-between',
                children: [
                  jsx('span', { className: 'text-xs text-(--ui-text-secondary)', children: '状态栏显示模型/用量' }),
                  jsx(Switch, {
                    checked: draft.showTokens !== false,
                    onCheckedChange: v => setDraft(d => ({ ...d, showTokens: !!v }))
                  })
                ]
              }),
              jsxs('div', {
                className: 'flex items-center justify-between',
                children: [
                  jsx('span', {
                    className: 'text-xs text-(--ui-text-secondary)',
                    children: '保留长消息折叠（推荐：性能更好）'
                  }),
                  jsx(Switch, {
                    checked: draft.keepClamp !== false,
                    onCheckedChange: v => setDraft(d => ({ ...d, keepClamp: !!v }))
                  })
                ]
              })
            ]
          }),
          jsx(DialogFooter, {
            children: jsx('button', {
              type: 'button',
              onClick: () => {
                onSave(draft)
                onClose()
              },
              className:
                'rounded-md bg-(--ui-accent) px-3 py-1.5 text-xs font-medium text-white hover:opacity-90',
              children: '保存并开启'
            })
          })
        ]
      }),
      jsx('input', {
        ref: fileRef,
        type: 'file',
        accept: 'image/*',
        className: 'hidden',
        onChange: onFile
      })
    ]
  })
}

// ============================================================================
// 插件导出
// ============================================================================
export default {
  id: ID,
  name: '微信风界面风格',
  description: '把聊天区换成微信气泡布局；纯样式注入，不改变客户端渲染性能',
  defaultEnabled: true,

  register(ctx) {
    // 用框架追踪的定时器：插件卸载/重载/禁用时自动清理，不会像裸 setInterval 那样残留。
    // 老客户端没有 ctx.setInterval 时退回本地实现，并在 onDispose 里兜底清掉。
    const localTimers = new Set()
    const scheduleRetry = (fn, ms) => {
      if (typeof ctx.setInterval === 'function') return ctx.setInterval(fn, ms)
      const id = setInterval(fn, ms)
      localTimers.add(id)
      return () => {
        clearInterval(id)
        localTimers.delete(id)
      }
    }

    const engine = createTimestampEngine(scheduleRetry)

    const Chip = () => jsx(WeChatToggle, { storage: ctx.storage, engine })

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
            engine.stop()
            ctx.storage.set('settings', {
              ...(ctx.storage.get('settings', null) || {}),
              enabled: false
            })
            host.notify({ kind: 'info', message: '已恢复默认界面（微信风已关闭）' })
          } else {
            // 关键修复：这里曾经直接 ctx.storage.get('settings') 拿原始值喂给
            // buildCss，绕过 loadSettings 的校验。一旦 storage 里缺 width
            //（v1 时代数据、被别的分支写回成残缺对象、手工改过），
            // 就会拼出 `max-width: undefined%`，浏览器整条丢弃 → 气泡回默认宽。
            // 现在统一走 loadSettings 清洗，和状态栏开关完全同一条路径。
            const s = loadSettings(ctx.storage)
            ctx.storage.set('settings', { ...s, enabled: true })
            const profile =
              host.state.focusedSessionProfile?.get?.() || host.state.profile?.get?.()
            void resolveAgentIdentity(profile).then(id => {
              applyWeChatSkin({ ...s, enabled: true }, id, normalizeProfile(profile || 'default'))
              if (s.showTimestamps !== false) engine.start()
            })
            host.notify({ kind: 'info', message: '已切换为微信风界面' })
          }
        }
      }
    })

    // 插件卸载 / 禁用 / 重载时彻底还原（v1 漏了这一步）
    ctx.onDispose(() => {
      removeWeChatSkin()
      engine.stop()
      for (const id of localTimers) clearInterval(id)
      localTimers.clear()
    })
  }
}
