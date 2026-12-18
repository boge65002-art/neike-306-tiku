(function () {
  'use strict';

  const KEY_MODES = new Set(['单选', '多选', '排序', '判断'])
  const ALL_MODES = ['单选', '多选', '判断', '排序', '填空', '自评', '待核对']
  const TYPES = ['questions', 'mnemonics', 'numbers', 'tests']
  const TYPE_LABELS = { questions: '题库', mnemonics: '速记', numbers: '数字填空', tests: '补充测试' }

  const state = {
    overview: null,
    files: [],
    browse: { type: 'questions', subject: 'med', topic: '', test: '', kind: '', query: '' },
    listFilter: '',
    kindFilter: '',
    numCategory: '',
    qview: null,
    mview: null,
    nview: null,
    view: 'browse', // browse | editor | mnemonic | number | search
    editing: null,
    mEditing: null,
    nEditing: null,
    saving: false,
    search: { query: '', type: 'questions', results: null, total: 0, loading: false },
  }

  const $ = sel => document.querySelector(sel)
  const mainInner = () => $('#main-inner')

  function esc(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;')
  }

  async function api(url, opts) {
    opts = opts || {}
    const res = await fetch(url, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    })
    let data = null
    try { data = await res.json() } catch (e) { /* ignore */ }
    if (!res.ok) throw new Error((data && data.error) || ('请求失败 (' + res.status + ')'))
    return data
  }

  let toastTimer = null
  function toast(message, kind) {
    const el = $('#toast')
    el.textContent = message
    el.className = 'show' + (kind === 'err' ? ' err' : kind === 'ok' ? ' ok' : '')
    clearTimeout(toastTimer)
    toastTimer = setTimeout(() => { el.className = '' }, kind === 'err' ? 4200 : 2600)
  }

  function autoGrow(el) {
    if (!el) return
    el.style.height = 'auto'
    el.style.height = Math.min(el.scrollHeight + 2, 2000) + 'px'
  }

  function fileMeta(file) {
    return state.files.find(f => f.file === file) || null
  }

  function subjectMeta(key) {
    const s = state.overview && state.overview.subjects && state.overview.subjects[key]
    return s || { label: key, sectionLabel: key + '章节' }
  }

  // ================= 概览数据 =================

  async function loadOverview() {
    const ov = await api('/api/overview')
    state.overview = ov
    state.files = ov.files || []
    const stats = ov.stats || {}
    const el = $('#head-stats')
    if (el) {
      el.textContent = (stats.files || 0) + ' 个文件 · ' + (stats.groups || 0) + ' 题组 · ' + (stats.mnemonics || 0) + ' 口诀 · ' + (stats.numbers || 0) + ' 数字'
    }
  }

  async function refreshOverview() {
    try {
      await loadOverview()
      renderClassbar()
      renderSidebar()
    } catch (e) { /* ignore */ }
  }

  // ================= 分类切换（类型 / 学科）与路由 =================

  function tabSubjects(type) {
    const ov = state.overview
    if (!ov) return ['med']
    if (type === 'mnemonics') return ov.order.mnemonicSubjects
    if (type === 'numbers') return ov.order.numericSubjects
    return ov.order.subjects
  }

  function ensureValidSubject() {
    const ov = state.overview
    if (!ov) return
    const b = state.browse
    const list = tabSubjects(b.type)
    if (!list.includes(b.subject)) b.subject = list[0]
    if (b.type === 'questions') {
      const qs = ov.questions.bySubject[b.subject]
      if (b.topic && !(qs && qs.topics.some(t => t.name === b.topic))) b.topic = ''
    } else if (b.type === 'mnemonics') {
      const ms = ov.mnemonics.bySubject[b.subject]
      if (b.topic && !(ms && ms.chapters.some(c => c.name === b.topic))) b.topic = ''
    } else if (b.type === 'numbers') {
      const ns = ov.numbers.bySubject[b.subject]
      if (b.topic && !(ns && ns.chapters.some(c => c.name === b.topic))) b.topic = ''
    } else if (b.type === 'tests') {
      const papers = ov.tests.bySubject[b.subject] || []
      if (b.test && !papers.some(p => p.id === b.test)) b.test = ''
    }
  }

  function browseHash() {
    const b = state.browse
    let h = '#/browse/' + b.type + '/' + b.subject
    const qs = []
    if (b.topic) qs.push('topic=' + encodeURIComponent(b.topic))
    if (b.test) qs.push('test=' + encodeURIComponent(b.test))
    return qs.length ? h + '?' + qs.join('&') : h
  }

  function setRouteHash(hash) {
    if (location.hash !== hash) {
      try { history.replaceState(null, '', hash) } catch (e) { location.hash = hash }
    }
  }

  function setBrowseHash() {
    setRouteHash(browseHash())
  }

  function readBrowseHash(m) {
    const type = m[1]
    const subject = m[2]
    if (!TYPES.includes(type)) return false
    const b = { type, subject, topic: '', test: '', kind: '', query: '' }
    if (m[3]) {
      const params = new URLSearchParams(m[3])
      b.topic = params.get('topic') || ''
      b.test = params.get('test') || ''
    }
    state.browse = b
    ensureValidSubject()
    return true
  }

  function renderClassbar() {
    const b = state.browse
    const mode = $('#mode-switch')
    if (mode) {
      mode.innerHTML = TYPES.map(t =>
        '<button type="button" role="tab" aria-selected="' + (b.type === t) + '" class="' + (b.type === t ? 'active' : '') + '" data-type="' + t + '">' + TYPE_LABELS[t] + '</button>'
      ).join('')
      mode.querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => switchType(btn.dataset.type)))
    }
    const subj = $('#subject-switch')
    if (subj) {
      const list = tabSubjects(b.type)
      subj.innerHTML = list.map(s =>
        '<button type="button" aria-pressed="' + (b.subject === s) + '" class="' + (b.subject === s ? 'active' : '') + '" data-subject="' + esc(s) + '">' + esc(subjectMeta(s).label) + '</button>'
      ).join('')
      subj.querySelectorAll('button').forEach(btn => btn.addEventListener('click', () => switchSubject(btn.dataset.subject)))
    }
    const hint = $('#classbar-hint')
    if (hint) {
      hint.textContent = b.type === 'questions' ? '按 学科 → 章节 → 题目 浏览并编辑'
        : b.type === 'mnemonics' ? '按 学科 → 章节 浏览并编辑速记口诀'
        : b.type === 'numbers' ? '按 学科 → 章节 浏览并编辑数字填空'
        : '按 学科 → 试卷 浏览并编辑补充测试'
    }
  }

  function resetListFilters() {
    state.listFilter = ''
    state.kindFilter = ''
    state.numCategory = ''
  }

  function switchType(type) {
    if (!confirmLeaveEditing()) return
    clearEditing()
    const b = state.browse
    b.type = type
    b.topic = ''
    b.test = ''
    b.kind = ''
    resetListFilters()
    ensureValidSubject()
    renderBrowse()
  }

  function switchSubject(subject) {
    if (!confirmLeaveEditing()) return
    clearEditing()
    const b = state.browse
    b.subject = subject
    b.topic = ''
    b.test = ''
    b.kind = ''
    resetListFilters()
    ensureValidSubject()
    renderBrowse()
  }

  function selectTopic(value) {
    if (!confirmLeaveEditing()) return
    clearEditing()
    const b = state.browse
    if (b.type === 'tests') b.test = value
    else b.topic = value
    b.kind = ''
    resetListFilters()
    renderBrowse()
  }

  function updateSearchPlaceholder() {
    const input = $('#global-search')
    if (!input) return
    const t = state.browse.type
    input.placeholder = t === 'mnemonics' ? '搜索口诀 / 关键词' : t === 'numbers' ? '搜索数字考点 / 关键词' : '搜索题目 / 关键词'
  }

  // ================= 侧边栏：章节 / 试卷导航 =================

  function navItemHtml(value, label, count, active) {
    return '<button type="button" class="nav-item' + (active ? ' active' : '') + '" data-nav="' + esc(value) + '" title="' + esc(label) + '">' +
      '<span class="ni-label">' + esc(label) + '</span><span class="ni-count">' + count + '</span></button>'
  }

  function renderSidebar() {
    if (!state.overview) return
    const b = state.browse
    const ov = state.overview
    const heading = $('#side-heading')
    let headingHtml = ''
    let html = ''
    if (b.type === 'questions') {
      const qs = ov.questions.bySubject[b.subject] || { groups: 0, topics: [] }
      headingHtml = '<span>' + esc(subjectMeta(b.subject).sectionLabel) + '</span><small>' + qs.groups + ' 组</small>'
      html += navItemHtml('', '全部章节', qs.groups, !b.topic)
      for (const t of qs.topics) html += navItemHtml(t.name, t.name, t.count, b.topic === t.name)
    } else if (b.type === 'tests') {
      const papers = ov.tests.bySubject[b.subject] || []
      headingHtml = '<span>' + esc(subjectMeta(b.subject).label) + ' · 补充测试</span><small>' + papers.length + ' 套</small>'
      html += navItemHtml('', '全部试卷', papers.length, !b.test)
      const byCat = new Map()
      for (const p of papers) {
        if (!byCat.has(p.category)) byCat.set(p.category, [])
        byCat.get(p.category).push(p)
      }
      for (const [cat, list] of byCat) {
        html += '<div class="file-group"><div class="file-group-title"><span>' + esc(cat) + '</span><span class="fg-count">' + list.length + '</span></div>'
        for (const p of list) html += navItemHtml(p.id, p.title, p.groupCount, b.test === p.id)
        html += '</div>'
      }
    } else if (b.type === 'mnemonics') {
      const ms = ov.mnemonics.bySubject[b.subject] || { count: 0, chapters: [] }
      headingHtml = '<span>' + esc(subjectMeta(b.subject).label) + ' · 速记章节</span><small>' + ms.count + ' 条</small>'
      html += navItemHtml('', '全部章节', ms.count, !b.topic)
      for (const c of ms.chapters) html += navItemHtml(c.name, c.name, c.count, b.topic === c.name)
    } else if (b.type === 'numbers') {
      const ns = ov.numbers.bySubject[b.subject] || { count: 0, blanks: 0, chapters: [] }
      headingHtml = '<span>' + esc(subjectMeta(b.subject).label) + ' · 数字章节</span><small>' + ns.count + ' 条</small>'
      html += navItemHtml('', '全部章节', ns.count, !b.topic)
      for (const c of ns.chapters) html += navItemHtml(c.name, c.name, c.count, b.topic === c.name)
    }
    if (heading) heading.innerHTML = headingHtml
    const list = $('#sidebar-list')
    if (!list) return
    list.innerHTML = html
    list.querySelectorAll('.nav-item').forEach(btn => btn.addEventListener('click', () => selectTopic(btn.dataset.nav)))
  }

  // ================= 浏览主区 =================

  function renderBrowse() {
    ensureValidSubject()
    state.view = 'browse'
    const s = $('#global-search')
    if (s && s.value) s.value = ''
    renderClassbar()
    renderSidebar()
    updateSearchPlaceholder()
    setBrowseHash()
    mainInner().innerHTML = '<div class="loading">正在加载…</div>'
    loadBrowseData()
  }

  let browseSeq = 0
  async function loadBrowseData() {
    const seq = ++browseSeq
    const b = state.browse
    try {
      if (b.type === 'questions') {
        const data = await api('/api/questions?subject=' + encodeURIComponent(b.subject) + (b.topic ? '&topic=' + encodeURIComponent(b.topic) : ''))
        if (seq !== browseSeq || state.view !== 'browse') return
        state.qview = { mode: 'questions', summaries: data.summaries || [] }
        renderQuestionList()
      } else if (b.type === 'tests') {
        if (!b.test) {
          if (seq !== browseSeq || state.view !== 'browse') return
          renderPaperList()
          return
        }
        const data = await api('/api/test?id=' + encodeURIComponent(b.test))
        if (seq !== browseSeq || state.view !== 'browse') return
        state.qview = { mode: 'tests', paper: data.paper, summaries: data.summaries || [] }
        renderQuestionList()
      } else if (b.type === 'mnemonics') {
        const data = await api('/api/mnemonics?subject=' + encodeURIComponent(b.subject) + (b.topic ? '&chapter=' + encodeURIComponent(b.topic) : ''))
        if (seq !== browseSeq || state.view !== 'browse') return
        state.mview = data
        renderMnemonicList()
      } else if (b.type === 'numbers') {
        const data = await api('/api/numbers?subject=' + encodeURIComponent(b.subject) + (b.topic ? '&chapter=' + encodeURIComponent(b.topic) : ''))
        if (seq !== browseSeq || state.view !== 'browse') return
        state.nview = data
        renderNumberList()
      }
    } catch (e) {
      if (seq !== browseSeq || state.view !== 'browse') return
      mainInner().innerHTML = '<div class="error-bar"><span>加载失败：' + esc(e.message) + '</span></div>'
    }
  }

  function kindNameOf(s) {
    return s.kindLabel || s.kind || '未标注题型'
  }

  function renderQuestionList() {
    const b = state.browse
    const qv = state.qview
    if (!qv) return
    const summaries = qv.summaries
    const isTests = qv.mode === 'tests'
    let title
    let sub
    if (isTests) {
      const p = qv.paper
      title = p.title
      sub = '补充测试 · ' + p.category + ' · ' + p.sourceLabel + ' · ' + summaries.length + ' 题组 · ' + summaries.reduce((n, s) => n + s.stemCount, 0) + ' 小题'
    } else {
      const sm = subjectMeta(b.subject)
      title = sm.label + ' · ' + (b.topic || '全部章节')
      const stems = summaries.reduce((n, s) => n + s.stemCount, 0)
      const fileCount = new Set(summaries.map(s => s.file)).size
      sub = '题库 · 共 ' + summaries.length + ' 题组 · ' + stems + ' 小题 · 来自 ' + fileCount + ' 个文件'
    }
    const kinds = new Map()
    for (const s of summaries) {
      const k = kindNameOf(s)
      kinds.set(k, (kinds.get(k) || 0) + 1)
    }
    const kindOpts = Array.from(kinds.entries()).sort((a, c) => c[1] - a[1] || a[0].localeCompare(c[0], 'zh-Hans-CN'))
    if (state.kindFilter && !kinds.has(state.kindFilter)) state.kindFilter = ''
    mainInner().innerHTML =
      '<div class="page-head"><div><h1>' + esc(title) + '</h1><div class="sub">' + esc(sub) + '</div></div></div>' +
      '<div class="list-tools">' +
        '<input id="list-filter" type="text" placeholder="在当前分类中筛选：标题 / 题干 / 题型 / 文件" value="' + esc(state.listFilter) + '" />' +
        '<select id="kind-filter" title="按题型筛选"><option value="">全部题型</option>' +
          kindOpts.map(([k, c]) => '<option value="' + esc(k) + '"' + (state.kindFilter === k ? ' selected' : '') + '>' + esc(k) + '（' + c + '）</option>').join('') +
        '</select>' +
        '<span class="res-count" id="list-count"></span>' +
      '</div>' +
      '<div class="group-list" id="group-list"></div>'
    const input = $('#list-filter')
    input.addEventListener('input', () => { state.listFilter = input.value; renderQCards() })
    const sel = $('#kind-filter')
    sel.addEventListener('change', () => { state.kindFilter = sel.value; renderQCards() })
    renderQCards()
  }

  function renderQCards() {
    const qv = state.qview
    if (!qv) return
    const all = qv.summaries
    const terms = state.listFilter.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const kind = state.kindFilter
    const list = all.filter(s => {
      if (kind && kindNameOf(s) !== kind) return false
      if (!terms.length) return true
      const hay = [s.title, s.id, s.topic, s.kindLabel, s.kind, s.fileLabel, s.file, s.preview].join('\n').toLowerCase()
      return terms.every(t => hay.includes(t))
    })
    const countEl = $('#list-count')
    if (countEl) countEl.textContent = (state.listFilter.trim() || kind) ? ('筛选 ' + list.length + ' / ' + all.length) : ('共 ' + all.length + ' 组')
    const container = $('#group-list')
    if (!container) return
    if (!list.length) {
      container.innerHTML = '<div class="loading">没有匹配的题组</div>'
      return
    }
    let html = ''
    for (const s of list) {
      const title = s.title || '（无标题）'
      html += '<button class="group-card" data-file="' + esc(s.file) + '" data-index="' + s.index + '">' +
        '<div class="gc-top"><span class="gc-title">' + esc(title) + '</span><span class="gc-id">' + esc(s.id) + '</span></div>' +
        '<div class="gc-meta">' +
          (s.topic ? '<span class="badge topic">' + esc(s.topic) + '</span>' : '') +
          (s.kindLabel ? '<span class="badge kind">' + esc(s.kindLabel) + '</span>' : '') +
          (s.fileLabel ? '<span class="badge file">' + esc(s.fileLabel) + '</span>' : '') +
          '<span class="gc-n">' + s.stemCount + ' 小题' + (s.optionCount ? ' · ' + s.optionCount + ' 选项' : '') + '</span>' +
        '</div>' +
        (s.preview ? '<div class="gc-preview">' + esc(s.preview) + '</div>' : '') +
      '</button>'
    }
    container.innerHTML = html
    container.querySelectorAll('.group-card').forEach(card => {
      card.addEventListener('click', () => openGroup(card.dataset.file, Number(card.dataset.index), { fromList: true }))
    })
  }

  function renderPaperList() {
    const b = state.browse
    const sm = subjectMeta(b.subject)
    const papers = (state.overview.tests.bySubject || {})[b.subject] || []
    const totalGroups = papers.reduce((n, p) => n + p.groupCount, 0)
    let html =
      '<div class="page-head"><div><h1>' + esc(sm.label) + ' · 补充测试</h1>' +
      '<div class="sub">共 ' + papers.length + ' 套试卷 · ' + totalGroups + ' 题组 · 点击试卷查看并编辑其中题目</div></div></div>'
    if (!papers.length) {
      html += '<div class="loading">该学科暂无补充测试试卷</div>'
    } else {
      html += '<div class="group-list paper-cards">'
      for (const p of papers) {
        html += '<button class="group-card paper-card" data-paper="' + esc(p.id) + '">' +
          '<div class="gc-top"><span class="gc-title">' + esc(p.title) + '</span><span class="gc-id">' + esc(p.id) + '</span></div>' +
          '<div class="gc-meta">' +
            '<span class="badge topic">' + esc(p.category) + '</span>' +
            '<span class="badge file">' + esc(p.sourceLabel) + '</span>' +
            '<span class="badge kind">' + esc(p.subjectLabel) + '</span>' +
            '<span class="gc-n">' + p.groupCount + ' 题组 · ' + p.stemCount + ' 小题</span>' +
          '</div>' +
        '</button>'
      }
      html += '</div>'
    }
    mainInner().innerHTML = html
    mainInner().querySelectorAll('.paper-card').forEach(card => {
      card.addEventListener('click', () => selectTopic(card.dataset.paper))
    })
  }

  function renderMnemonicList() {
    const b = state.browse
    const mv = state.mview
    if (!mv) return
    const sm = subjectMeta(b.subject)
    const items = mv.items || []
    const title = sm.label + ' · ' + (b.topic || '全部章节')
    const totalPairs = items.reduce((n, it) => n + (it.pairs ? it.pairs.length : 0), 0)
    mainInner().innerHTML =
      '<div class="page-head"><div><h1>' + esc(title) + '</h1>' +
      '<div class="sub">速记 · 共 ' + items.length + ' 条口诀 · ' + totalPairs + ' 组口诀对照</div></div></div>' +
      '<div class="list-tools">' +
        '<input id="list-filter" type="text" placeholder="筛选口诀：标题 / 口诀 / 释义 / 小节" value="' + esc(state.listFilter) + '" />' +
        '<span class="res-count" id="list-count"></span>' +
      '</div>' +
      '<div class="group-list" id="group-list"></div>'
    const input = $('#list-filter')
    input.addEventListener('input', () => { state.listFilter = input.value; renderMCards() })
    renderMCards()
  }

  function renderMCards() {
    const mv = state.mview
    if (!mv) return
    const all = mv.items || []
    const terms = state.listFilter.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const list = all.filter(it => {
      if (!terms.length) return true
      const hay = [
        it.title, it.section, it.chapter, it.scope,
        (it.pairs || []).map(p => p[0]).join('\n'),
        (it.pairs || []).map(p => p[1]).join('\n'),
        it.textPreview,
      ].join('\n').toLowerCase()
      return terms.every(t => hay.includes(t))
    })
    const countEl = $('#list-count')
    if (countEl) countEl.textContent = state.listFilter.trim() ? ('筛选 ' + list.length + ' / ' + all.length) : ('共 ' + all.length + ' 条')
    const container = $('#group-list')
    if (!container) return
    if (!list.length) {
      container.innerHTML = '<div class="loading">没有匹配的口诀</div>'
      return
    }
    let html = ''
    for (const it of list) {
      const pairs = it.pairs || []
      html += '<button class="group-card" data-id="' + esc(it.id) + '">' +
        '<div class="gc-top"><span class="gc-title"><span class="mn-no">#' + esc(it.number) + '</span>' + esc(it.title || '（无标题）') + '</span><span class="gc-id">' + esc(it.id) + '</span></div>' +
        '<div class="gc-meta">' +
          (it.chapter ? '<span class="badge topic">' + esc(it.chapter) + '</span>' : '') +
          (it.section ? '<span class="badge sec" title="' + esc(it.section) + '">' + esc(it.section) + '</span>' : '') +
          '<span class="gc-n">' + pairs.length + ' 组口诀对照</span>' +
        '</div>' +
        (pairs.length ? '<div class="mn-pairs">' + pairs.slice(0, 3).map(p => '<div class="mn-pair"><b>' + esc(p[0]) + '</b><i>→</i><span>' + esc(p[1]) + '</span></div>').join('') + '</div>' : '') +
        (it.textPreview ? '<div class="mn-text-preview">' + esc(it.textPreview) + '</div>' : '') +
      '</button>'
    }
    container.innerHTML = html
    container.querySelectorAll('.group-card').forEach(card => {
      card.addEventListener('click', () => openMnemonic(card.dataset.id, { keepBrowse: true }))
    })
  }

  function renderNumberList() {
    const b = state.browse
    const nv = state.nview
    if (!nv) return
    const sm = subjectMeta(b.subject)
    const items = nv.items || []
    const title = sm.label + ' · ' + (b.topic || '全部章节')
    const totalBlanks = items.reduce((n, it) => n + it.blankCount, 0)
    const cats = new Map()
    for (const it of items) cats.set(it.category, (cats.get(it.category) || 0) + 1)
    if (state.numCategory && !cats.has(state.numCategory)) state.numCategory = ''
    mainInner().innerHTML =
      '<div class="page-head"><div><h1>' + esc(title) + '</h1>' +
      '<div class="sub">数字填空 · 共 ' + items.length + ' 条数字考点 · ' + totalBlanks + ' 个填空</div></div></div>' +
      '<div class="list-tools">' +
        '<input id="list-filter" type="text" placeholder="筛选数字考点：标题 / 内容 / 小节 / 类别" value="' + esc(state.listFilter) + '" />' +
        '<select id="cat-filter" title="按类别筛选"><option value="">全部类别</option>' +
          Array.from(cats.entries()).sort((a, c) => c[1] - a[1]).map(([k, c]) => '<option value="' + esc(k) + '"' + (state.numCategory === k ? ' selected' : '') + '>' + esc(k) + '（' + c + '）</option>').join('') +
        '</select>' +
        '<span class="res-count" id="list-count"></span>' +
      '</div>' +
      '<div class="group-list" id="group-list"></div>'
    const input = $('#list-filter')
    input.addEventListener('input', () => { state.listFilter = input.value; renderNCards() })
    const sel = $('#cat-filter')
    sel.addEventListener('change', () => { state.numCategory = sel.value; renderNCards() })
    renderNCards()
  }

  function renderNCards() {
    const nv = state.nview
    if (!nv) return
    const all = nv.items || []
    const terms = state.listFilter.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const cat = state.numCategory
    const list = all.filter(it => {
      if (cat && it.category !== cat) return false
      if (!terms.length) return true
      const hay = [it.title, it.section, it.chapter, it.category, it.preview].join('\n').toLowerCase()
      return terms.every(t => hay.includes(t))
    })
    const countEl = $('#list-count')
    if (countEl) countEl.textContent = (state.listFilter.trim() || cat) ? ('筛选 ' + list.length + ' / ' + all.length) : ('共 ' + all.length + ' 条')
    const container = $('#group-list')
    if (!container) return
    if (!list.length) {
      container.innerHTML = '<div class="loading">没有匹配的数字考点</div>'
      return
    }
    let html = ''
    for (const it of list) {
      html += '<button class="group-card" data-id="' + esc(it.id) + '">' +
        '<div class="gc-top"><span class="gc-title">' + esc(it.title || '（无标题）') + '</span><span class="gc-id">' + esc(it.id) + '</span></div>' +
        '<div class="gc-meta">' +
          (it.chapter ? '<span class="badge topic">' + esc(it.chapter) + '</span>' : '') +
          (it.section ? '<span class="badge sec" title="' + esc(it.section) + '">' + esc(it.section) + '</span>' : '') +
          (it.category ? '<span class="badge kind">' + esc(it.category) + '</span>' : '') +
          '<span class="gc-n">' + it.blankCount + ' 个空</span>' +
        '</div>' +
        (it.preview ? '<div class="gc-preview">' + esc(it.preview) + '</div>' : '') +
      '</button>'
    }
    container.innerHTML = html
    container.querySelectorAll('.group-card').forEach(card => {
      card.addEventListener('click', () => openNumber(card.dataset.id, { keepBrowse: true }))
    })
  }

  // ================= 编辑状态公共逻辑 =================

  function editingContext() {
    if (state.view === 'editor' && state.editing) return { kind: 'group', ed: state.editing }
    if (state.view === 'mnemonic' && state.mEditing) return { kind: 'mnemonic', ed: state.mEditing }
    if (state.view === 'number' && state.nEditing) return { kind: 'number', ed: state.nEditing }
    return null
  }

  function editData(ed, kind) {
    return kind === 'group' ? ed.group : ed.item
  }

  function isDirty() {
    const ctx = editingContext()
    if (!ctx) return false
    return JSON.stringify(editData(ctx.ed, ctx.kind)) !== ctx.ed.snapshot
  }

  function confirmLeaveEditing() {
    if (isDirty()) {
      return window.confirm('当前题目有未保存的修改，确定要放弃这些修改吗？')
    }
    return true
  }

  function clearEditing() {
    state.editing = null
    state.mEditing = null
    state.nEditing = null
  }

  function goBackFromEditor() {
    if (!confirmLeaveEditing()) return
    clearEditing()
    renderBrowse()
  }

  function updateDirty() {
    const flag = $('#dirty-flag')
    if (flag) flag.hidden = !isDirty()
  }

  function showEditorError(message) {
    const bar = $('#editor-error')
    if (!bar) return
    if (!message) { bar.hidden = true; bar.innerHTML = ''; return }
    bar.hidden = false
    bar.innerHTML = '<span>' + esc(message) + '</span><button type="button" id="err-close">关闭</button>'
    $('#err-close').addEventListener('click', () => showEditorError(''))
  }

  function setSaveBusy(busy) {
    const btn = $('#btn-save')
    if (!btn) return
    btn.disabled = busy
    btn.textContent = busy ? '保存中…' : '保存'
    if (!busy) {
      const kbd = document.createElement('kbd')
      kbd.textContent = 'Ctrl+S'
      btn.appendChild(document.createTextNode(' '))
      btn.appendChild(kbd)
    }
  }

  // ================= 题组编辑器 =================

  function alignBrowseForGroup(file, group) {
    const meta = fileMeta(file)
    const subject = meta ? meta.subject : 'med'
    const ov = state.overview
    const qs = ov && ov.questions.bySubject[subject]
    let topic = group && typeof group.topic === 'string' ? group.topic : ''
    if (qs && topic && !qs.topics.some(t => t.name === topic)) topic = ''
    state.browse = { type: 'questions', subject, topic, test: '', kind: '', query: '' }
  }

  async function openGroup(file, index, opts) {
    opts = opts || {}
    if (!confirmLeaveEditing()) return 'cancel'
    let data
    try {
      data = await api('/api/group?file=' + encodeURIComponent(file) + '&index=' + index)
    } catch (e) {
      toast('打开失败：' + e.message, 'err')
      return false
    }
    clearEditing()
    if (!opts.fromList) alignBrowseForGroup(file, data.group)
    const meta = fileMeta(file)
    const topicSet = new Set()
    if (Array.isArray(data.topics)) {
      for (const t of data.topics) if (typeof t === 'string' && t && t !== '全部') topicSet.add(t)
    }
    const ov = state.overview
    if (meta && ov && ov.questions.bySubject[meta.subject]) {
      for (const t of ov.questions.bySubject[meta.subject].topics) topicSet.add(t.name)
    }
    state.editing = {
      file,
      index: data.index,
      originalId: data.group.id,
      group: data.group,
      snapshot: JSON.stringify(data.group),
      jsonMode: false,
      topics: Array.from(topicSet),
    }
    state.view = 'editor'
    setRouteHash('#/f/' + encodeURIComponent(file) + '/' + data.index)
    renderClassbar()
    renderSidebar()
    updateSearchPlaceholder()
    renderEditor()
    return true
  }

  function renderEditor() {
    const ed = state.editing
    if (!ed) { renderBrowse(); return }
    const meta = fileMeta(ed.file)
    const g = ed.group
    const topicsHtml = (ed.topics || []).map(t => '<option value="' + esc(t) + '"></option>').join('')

    mainInner().innerHTML =
      '<div class="editor-top">' +
        '<button class="btn ghost" id="btn-back">← 返回列表</button>' +
        '<div class="ed-crumb">' +
          '<span>' + esc(meta ? meta.subjectLabel + ' · ' + meta.label : ed.file) + '</span>' +
          '<span class="crumb-sep">/</span><code>' + esc(ed.file) + '</code>' +
          '<span class="crumb-sep">/</span><span class="crumb-id">' + esc(g.id) + '</span>' +
        '</div>' +
        '<div class="ed-actions">' +
          '<span id="dirty-flag" class="dirty-flag" hidden>● 未保存</span>' +
          '<button class="btn" id="btn-json">编辑原始 JSON</button>' +
          '<button class="btn" id="btn-reset">重置</button>' +
          '<button class="btn primary" id="btn-save">保存 <kbd>Ctrl+S</kbd></button>' +
        '</div>' +
      '</div>' +
      '<div id="editor-error" class="error-bar" hidden></div>' +
      '<div id="editor-form">' +
        '<section class="card">' +
          '<div class="card-title">基本信息</div>' +
          '<div class="form-grid">' +
            '<label class="field"><span>题组标题</span><input id="f-title" type="text" value="' + esc(g.title || '') + '" placeholder="题组标题" /></label>' +
            '<label class="field"><span>主题 / 章节</span><input id="f-topic" type="text" list="topic-datalist" value="' + esc(g.topic || '') + '" placeholder="主题" /></label>' +
          '</div>' +
          '<datalist id="topic-datalist">' + topicsHtml + '</datalist>' +
          '<div class="meta-line">' +
            '<span class="mono">ID: ' + esc(g.id) + '</span>' +
            (g.kindLabel ? '<span class="badge kind">' + esc(g.kindLabel) + '</span>' : '') +
            (g.kind ? '<span class="badge">' + esc(g.kind) + '</span>' : '') +
            (g.page != null ? '<span class="badge">原书页 ' + esc(g.page) + '</span>' : '') +
            (meta ? '<span class="badge file">' + esc(meta.file) + '</span>' : '') +
          '</div>' +
          (g.sourceText ? '<details class="source-details"><summary>原始来源文本（只读参考）</summary><pre>' + esc(g.sourceText) + '</pre></details>' : '') +
        '</section>' +
        '<section class="card" id="card-options" hidden></section>' +
        '<section class="card" id="card-stems"></section>' +
      '</div>' +
      '<div id="editor-json" hidden>' +
        '<section class="card">' +
          '<div class="card-title">原始 JSON（整组）</div>' +
          '<p class="hint">直接编辑整个题组的 JSON。切回表单或保存时会解析并校验；除常用字段外的其他字段也会原样保留。</p>' +
          '<textarea id="json-text" spellcheck="false"></textarea>' +
        '</section>' +
      '</div>'

    $('#btn-back').addEventListener('click', goBackFromEditor)
    $('#btn-json').addEventListener('click', toggleJsonMode)
    $('#btn-reset').addEventListener('click', resetEditing)
    $('#btn-save').addEventListener('click', saveGroup)

    $('#f-title').addEventListener('input', e => { ed.group.title = e.target.value; updateDirty() })
    $('#f-topic').addEventListener('input', e => { ed.group.topic = e.target.value; updateDirty() })

    renderOptionsSection()
    renderStemsSection()
    updateDirty()
  }

  function renderOptionsSection() {
    const ed = state.editing
    if (!ed) return
    const card = $('#card-options')
    if (!card) return
    const g = ed.group
    if (!Array.isArray(g.options)) { card.hidden = true; card.innerHTML = ''; return }
    card.hidden = false
    card.innerHTML =
      '<div class="card-title">选项 <span class="count">' + g.options.length + '</span></div>' +
      '<div id="options-list"></div>' +
      '<button class="btn small" id="btn-add-option">＋ 添加选项</button>'

    const list = $('#options-list')
    g.options.forEach((opt, i) => {
      const row = document.createElement('div')
      row.className = 'opt-row'
      row.innerHTML =
        '<input class="opt-key" maxlength="6" value="' + esc(opt.key || '') + '" title="选项 key" />' +
        '<textarea class="opt-label" rows="1" placeholder="选项内容">' + esc(opt.label || '') + '</textarea>' +
        '<button class="icon-btn del-option" title="删除该选项">✕</button>'
      const keyInput = row.querySelector('.opt-key')
      const labelInput = row.querySelector('.opt-label')
      keyInput.addEventListener('input', () => {
        const oldKey = opt.key
        const newKey = keyInput.value.trim()
        opt.key = newKey
        if (oldKey && newKey && oldKey !== newKey) {
          for (const stem of g.stems) {
            if (Array.isArray(stem.answer)) {
              stem.answer = stem.answer.map(a => (a === oldKey ? newKey : a))
            }
          }
          renderStemsSection()
        }
        updateDirty()
      })
      labelInput.addEventListener('input', () => { opt.label = labelInput.value; autoGrow(labelInput); updateDirty() })
      row.querySelector('.del-option').addEventListener('click', () => {
        const key = opt.key
        let used = 0
        for (const stem of g.stems) {
          if (Array.isArray(stem.answer) && stem.answer.includes(key)) used++
        }
        const msg = used > 0
          ? '选项 ' + key + ' 被 ' + used + ' 个小题的答案引用，删除后会同时从这些答案中移除。确定删除？'
          : '确定删除选项 ' + key + '？'
        if (!window.confirm(msg)) return
        g.options.splice(i, 1)
        if (used > 0) {
          for (const stem of g.stems) {
            if (Array.isArray(stem.answer)) stem.answer = stem.answer.filter(a => a !== key)
          }
        }
        renderOptionsSection()
        renderStemsSection()
        updateDirty()
      })
      list.appendChild(row)
      autoGrow(labelInput)
    })

    $('#btn-add-option').addEventListener('click', () => {
      const used = new Set(g.options.map(o => o.key))
      let key = ''
      for (let c = 0; c < 26; c++) {
        const cand = String.fromCharCode(65 + c)
        if (!used.has(cand)) { key = cand; break }
      }
      if (!key) key = 'O' + (g.options.length + 1)
      g.options.push({ key, label: '' })
      renderOptionsSection()
      renderStemsSection()
      updateDirty()
      const rows = $('#options-list').querySelectorAll('.opt-row')
      const last = rows[rows.length - 1]
      if (last) last.querySelector('.opt-label').focus()
    })
  }

  function answerUsesKeys(group, stem) {
    const hasOptions = Array.isArray(group.options) && group.options.length > 0
    if (!hasOptions) return false
    const mode = stem.answerMode || ''
    return KEY_MODES.has(mode) || !mode
  }

  function renderStemsSection() {
    const ed = state.editing
    if (!ed) return
    const card = $('#card-stems')
    if (!card) return
    const g = ed.group
    if (!Array.isArray(g.stems)) g.stems = []

    card.innerHTML =
      '<div class="card-title">小题 / 题干 <span class="count">' + g.stems.length + '</span></div>' +
      '<div id="stems-list"></div>' +
      '<button class="btn small" id="btn-add-stem">＋ 添加小题</button>'

    const list = $('#stems-list')
    g.stems.forEach((stem, i) => {
      const wrap = document.createElement('div')
      wrap.className = 'stem-card'
      const hasOptions = Array.isArray(g.options) && g.options.length > 0
      const useKeys = answerUsesKeys(g, stem)
      const mode = stem.answerMode || ''
      const modeOptions = ALL_MODES.includes(mode) || !mode ? ALL_MODES : ALL_MODES.concat([mode])
      const modeHtml = '<option value="">（未设置）</option>' + modeOptions.map(m =>
        '<option value="' + esc(m) + '"' + (m === mode ? ' selected' : '') + '>' + esc(m) + '</option>'
      ).join('')

      let answerHtml = ''
      if (useKeys) {
        const answerSet = new Set(Array.isArray(stem.answer) ? stem.answer : [])
        const chips = g.options.map(opt => {
          const label = String(opt.label || '').replace(/\s+/g, ' ')
          return '<button type="button" class="chip' + (answerSet.has(opt.key) ? ' active' : '') + '" data-key="' + esc(opt.key) + '" title="' + esc(opt.key + '. ' + label) + '">' +
            '<b>' + esc(opt.key) + '</b><span>' + esc(label.slice(0, 26)) + (label.length > 26 ? '…' : '') + '</span></button>'
        }).join('')
        const hint = mode === '排序' ? '按正确顺序用逗号分隔，如 D,A,C,B' : mode === '单选' ? '单选：点击选项，或填写一个 key' : '多个答案用逗号分隔，如 A,C'
        answerHtml =
          '<div class="answer-line">' +
            '<span class="ans-label">答案</span>' +
            '<input class="answer-input" type="text" value="' + esc((stem.answer || []).join(',')) + '" placeholder="如 A 或 A,C" />' +
            '<span class="hint">' + hint + '</span>' +
          '</div>' +
          (chips ? '<div class="chips">' + chips + '</div>' : '')
      } else if (hasOptions) {
        const lines = Array.isArray(stem.answer) ? stem.answer.join('\n') : ''
        answerHtml =
          '<div class="answer-lines-wrap">' +
            '<span class="ans-label">答案' + (mode ? '（' + esc(mode) + '）' : '') + '：每行一个</span>' +
            '<textarea class="answer-lines" rows="' + Math.max(1, Math.min(6, (stem.answer || []).length || 1)) + '" placeholder="每行填写一个答案">' + esc(lines) + '</textarea>' +
          '</div>'
      } else {
        const lines = Array.isArray(stem.answer) ? stem.answer.join('\n') : ''
        answerHtml =
          '<div class="answer-lines-wrap">' +
            '<span class="ans-label">答案（填空题等，每行一个，按空格顺序对应）</span>' +
            '<textarea class="answer-lines" rows="' + Math.max(1, Math.min(6, (stem.answer || []).length || 1)) + '" placeholder="每行填写一个答案">' + esc(lines) + '</textarea>' +
          '</div>'
      }

      wrap.innerHTML =
        '<div class="stem-head">' +
          '<span class="stem-no">#' + (i + 1) + '</span>' +
          '<label class="mode-wrap">题型 <select class="stem-mode">' + modeHtml + '</select></label>' +
          '<span class="grow"></span>' +
          (stem.number != null ? '<span class="stem-meta">原题号 ' + esc(stem.number) + '</span>' : '') +
          '<button type="button" class="icon-btn del-stem" title="删除该小题">✕ 删除</button>' +
        '</div>' +
        '<textarea class="stem-text" rows="2" placeholder="题干内容">' + esc(stem.text || '') + '</textarea>' +
        answerHtml +
        '<textarea class="stem-expl" rows="1" placeholder="解析（可选，留空则不保存解析）">' + esc(stem.explanation || '') + '</textarea>'

      const textEl = wrap.querySelector('.stem-text')
      const explEl = wrap.querySelector('.stem-expl')
      const modeEl = wrap.querySelector('.stem-mode')
      textEl.addEventListener('input', () => { stem.text = textEl.value; autoGrow(textEl); updateDirty() })
      explEl.addEventListener('input', () => {
        if (explEl.value.trim() === '') delete stem.explanation
        else stem.explanation = explEl.value
        autoGrow(explEl)
        updateDirty()
      })
      modeEl.addEventListener('change', () => {
        if (modeEl.value) stem.answerMode = modeEl.value
        else delete stem.answerMode
        renderStemsSection()
        updateDirty()
      })
      wrap.querySelector('.del-stem').addEventListener('click', () => {
        if (g.stems.length <= 1) { toast('至少保留一个小题', 'err'); return }
        if (!window.confirm('确定删除第 ' + (i + 1) + ' 题？')) return
        g.stems.splice(i, 1)
        renderStemsSection()
        updateDirty()
      })

      if (useKeys) {
        const answerInput = wrap.querySelector('.answer-input')
        const chips = Array.from(wrap.querySelectorAll('.chip'))
        const syncChips = () => {
          const set = new Set(Array.isArray(stem.answer) ? stem.answer : [])
          chips.forEach(chip => chip.classList.toggle('active', set.has(chip.dataset.key)))
        }
        answerInput.addEventListener('input', () => {
          stem.answer = answerInput.value.split(/[,，、\s]+/).map(s => s.trim()).filter(Boolean)
          syncChips()
          updateDirty()
        })
        chips.forEach(chip => {
          chip.addEventListener('click', () => {
            const key = chip.dataset.key
            const cur = Array.isArray(stem.answer) ? stem.answer : []
            if (mode === '单选') {
              stem.answer = [key]
            } else if (cur.includes(key)) {
              stem.answer = cur.filter(k => k !== key)
            } else {
              stem.answer = cur.concat([key])
            }
            answerInput.value = stem.answer.join(',')
            syncChips()
            updateDirty()
          })
        })
      } else {
        const linesEl = wrap.querySelector('.answer-lines')
        if (linesEl) {
          linesEl.addEventListener('input', () => {
            stem.answer = linesEl.value.split('\n').map(s => s.trim()).filter(Boolean)
            autoGrow(linesEl)
            updateDirty()
          })
          autoGrow(linesEl)
        }
      }

      list.appendChild(wrap)
      autoGrow(textEl)
      autoGrow(explEl)
    })

    $('#btn-add-stem').addEventListener('click', () => {
      const hasOptions = Array.isArray(g.options) && g.options.length > 0
      const last = g.stems[g.stems.length - 1]
      const newStem = { text: '', answer: [], answerMode: (last && last.answerMode) || (hasOptions ? '单选' : '填空') }
      g.stems.push(newStem)
      renderStemsSection()
      updateDirty()
      const cards = $('#stems-list').querySelectorAll('.stem-card')
      const lastCard = cards[cards.length - 1]
      if (lastCard) {
        lastCard.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        lastCard.querySelector('.stem-text').focus()
      }
    })
  }

  function toggleJsonMode() {
    const ed = state.editing
    if (!ed) return
    if (!ed.jsonMode) {
      $('#json-text').value = JSON.stringify(ed.group, null, 2)
      ed.jsonMode = true
      $('#editor-form').hidden = true
      $('#editor-json').hidden = false
      $('#btn-json').textContent = '返回表单编辑'
    } else {
      try {
        const parsed = JSON.parse($('#json-text').value)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('最外层必须是一个 JSON 对象')
        ed.group = parsed
        ed.jsonMode = false
        showEditorError('')
        $('#editor-form').hidden = false
        $('#editor-json').hidden = true
        $('#btn-json').textContent = '编辑原始 JSON'
        renderEditorFormSections()
        updateDirty()
      } catch (e) {
        showEditorError('JSON 解析失败：' + e.message)
      }
    }
  }

  function renderEditorFormSections() {
    const ed = state.editing
    if (!ed) return
    const g = ed.group
    const titleEl = $('#f-title')
    const topicEl = $('#f-topic')
    if (titleEl) titleEl.value = g.title || ''
    if (topicEl) topicEl.value = g.topic || ''
    renderOptionsSection()
    renderStemsSection()
  }

  function resetEditing() {
    const ed = state.editing
    if (!ed) return
    if (!isDirty()) { toast('当前没有未保存的修改'); return }
    if (!window.confirm('放弃当前修改并恢复为上次保存的内容？')) return
    ed.group = JSON.parse(ed.snapshot)
    ed.jsonMode = false
    showEditorError('')
    $('#editor-form').hidden = false
    $('#editor-json').hidden = true
    $('#btn-json').textContent = '编辑原始 JSON'
    renderEditorFormSections()
    updateDirty()
  }

  function normalizeGroup(group) {
    const copy = JSON.parse(JSON.stringify(group))
    if (copy.title === '') delete copy.title
    if (copy.topic === '') delete copy.topic
    if (Array.isArray(copy.stems)) {
      for (const stem of copy.stems) {
        if (typeof stem.explanation === 'string' && stem.explanation.trim() === '') delete stem.explanation
        if (Array.isArray(stem.answer)) stem.answer = stem.answer.map(a => String(a).trim())
      }
    }
    if (Array.isArray(copy.options)) {
      for (const opt of copy.options) if (typeof opt.key === 'string') opt.key = opt.key.trim()
    }
    return copy
  }

  function clientValidate(group) {
    if (!group || typeof group !== 'object' || Array.isArray(group)) return '题组必须是一个 JSON 对象'
    if (typeof group.id !== 'string' || !group.id) return '题组缺少 id'
    let keys = null
    if (group.options !== undefined) {
      if (!Array.isArray(group.options)) return 'options 必须是数组'
      keys = new Set()
      for (let i = 0; i < group.options.length; i++) {
        const opt = group.options[i]
        if (!opt || typeof opt !== 'object') return '第 ' + (i + 1) + ' 个选项格式错误'
        if (typeof opt.key !== 'string' || !opt.key.trim()) return '第 ' + (i + 1) + ' 个选项缺少 key'
        if (keys.has(opt.key.trim())) return '选项 key 重复：' + opt.key
        keys.add(opt.key.trim())
        if (typeof opt.label !== 'string') return '选项 ' + opt.key + ' 的内容必须是字符串'
      }
    }
    if (!Array.isArray(group.stems) || group.stems.length === 0) return '至少需要保留一个小题'
    for (let i = 0; i < group.stems.length; i++) {
      const stem = group.stems[i]
      const no = '第 ' + (i + 1) + ' 题'
      if (!stem || typeof stem !== 'object' || Array.isArray(stem)) return no + '格式错误'
      if (typeof stem.text !== 'string') return no + '的题干必须是字符串'
      if (!Array.isArray(stem.answer)) return no + '的 answer 必须是数组'
      for (const a of stem.answer) if (typeof a !== 'string') return no + '的答案项必须是字符串'
      const mode = stem.answerMode || ''
      if (keys && keys.size > 0 && KEY_MODES.has(mode)) {
        for (const a of stem.answer) {
          if (!keys.has(String(a).trim())) return no + '的答案 "' + a + '" 不在选项 key（' + Array.from(keys).join(' / ') + '）中'
        }
      }
      if (mode === '单选' && stem.answer.length > 1) return no + '是单选题，但填写了多个答案'
    }
    return null
  }

  async function saveGroup() {
    const ed = state.editing
    if (!ed || state.saving) return
    showEditorError('')
    let rawGroup = ed.group
    if (ed.jsonMode) {
      try {
        rawGroup = JSON.parse($('#json-text').value)
      } catch (e) {
        showEditorError('JSON 解析失败，未保存：' + e.message)
        return
      }
    }
    const payload = normalizeGroup(rawGroup)
    const err = clientValidate(payload)
    if (err) {
      showEditorError('无法保存：' + err)
      toast('无法保存：' + err, 'err')
      return
    }
    const emptyTexts = []
    payload.stems.forEach((stem, i) => {
      if (!stem.text.trim() && !stem.image) emptyTexts.push(i + 1)
    })
    if (emptyTexts.length && !window.confirm('第 ' + emptyTexts.join('、') + ' 题的题干为空且没有图片，确定继续保存吗？')) return
    state.saving = true
    setSaveBusy(true)
    try {
      const resp = await api('/api/group', {
        method: 'PUT',
        body: { file: ed.file, index: ed.index, originalId: ed.originalId, group: payload },
      })
      ed.group = resp.group
      ed.snapshot = JSON.stringify(resp.group)
      ed.index = resp.index
      if (ed.jsonMode) $('#json-text').value = JSON.stringify(resp.group, null, 2)
      const newTopic = String(resp.group.topic || '').trim()
      if (newTopic && !ed.topics.includes(newTopic)) {
        ed.topics.push(newTopic)
        const dl = $('#topic-datalist')
        if (dl) dl.innerHTML += '<option value="' + esc(newTopic) + '"></option>'
      }
      const meta = fileMeta(ed.file)
      if (state.browse.type === 'questions' && meta && state.browse.subject === meta.subject && state.browse.topic) {
        state.browse.topic = newTopic
      }
      if (!ed.jsonMode) renderEditorFormSections()
      updateDirty()
      toast('已保存 ✓（备份：' + resp.backup + '）', 'ok')
      refreshOverview()
    } catch (e) {
      showEditorError('保存失败：' + e.message)
      toast('保存失败：' + e.message, 'err')
    } finally {
      state.saving = false
      setSaveBusy(false)
    }
  }

  // ================= 速记（口诀）编辑器 =================

  function alignBrowseForItem(type, item) {
    state.browse = { type, subject: String(item.subject || ''), topic: String(item.chapter || ''), test: '', kind: '', query: '' }
    ensureValidSubject()
  }

  async function openMnemonic(id, opts) {
    opts = opts || {}
    if (!confirmLeaveEditing()) return 'cancel'
    let data
    try {
      data = await api('/api/mnemonic?id=' + encodeURIComponent(id))
    } catch (e) {
      toast('打开失败：' + e.message, 'err')
      return false
    }
    clearEditing()
    const item = data.item
    state.mEditing = { id: item.id, index: data.index, originalId: item.id, item, snapshot: JSON.stringify(item), jsonMode: false }
    state.view = 'mnemonic'
    if (!opts.keepBrowse) alignBrowseForItem('mnemonics', item)
    setRouteHash('#/m/' + encodeURIComponent(item.id))
    renderClassbar()
    renderSidebar()
    updateSearchPlaceholder()
    renderMnemonicEditor()
    return true
  }

  function renderMnemonicEditor() {
    const ed = state.mEditing
    if (!ed) { renderBrowse(); return }
    const it = ed.item
    const ov = state.overview
    const sm = subjectMeta(it.subject)
    const chapters = []
    if (ov && ov.mnemonics.bySubject[it.subject]) {
      for (const c of ov.mnemonics.bySubject[it.subject].chapters) chapters.push(c.name)
    }
    if (it.chapter && !chapters.includes(it.chapter)) chapters.push(it.chapter)
    const locs = Array.isArray(it.locations) ? it.locations : []
    const num = it.number != null ? it.number : ed.index + 1
    mainInner().innerHTML =
      '<div class="editor-top">' +
        '<button class="btn ghost" id="btn-back">← 返回列表</button>' +
        '<div class="ed-crumb">' +
          '<span>速记</span><span class="crumb-sep">/</span>' +
          '<span>' + esc(sm.label) + (it.chapter ? ' · ' + esc(it.chapter) : '') + '</span>' +
          '<span class="crumb-sep">/</span><span class="crumb-id">' + esc('#' + num + ' ' + it.id) + '</span>' +
        '</div>' +
        '<div class="ed-actions">' +
          '<span id="dirty-flag" class="dirty-flag" hidden>● 未保存</span>' +
          '<button class="btn" id="btn-json">编辑原始 JSON</button>' +
          '<button class="btn" id="btn-reset">重置</button>' +
          '<button class="btn primary" id="btn-save">保存 <kbd>Ctrl+S</kbd></button>' +
        '</div>' +
      '</div>' +
      '<div id="editor-error" class="error-bar" hidden></div>' +
      '<div id="editor-form">' +
        '<section class="card">' +
          '<div class="card-title">基本信息</div>' +
          '<div class="form-grid">' +
            '<label class="field"><span>口诀标题</span><input id="m-title" type="text" value="' + esc(it.title || '') + '" placeholder="口诀标题" /></label>' +
            '<label class="field"><span>章节（系统）</span><input id="m-chapter" type="text" list="m-chapter-datalist" value="' + esc(it.chapter || '') + '" placeholder="如：呼吸系统" /></label>' +
            '<label class="field"><span>小节</span><input id="m-section" type="text" value="' + esc(it.section || '') + '" placeholder="如：COPD" /></label>' +
            '<label class="field"><span>适用范围 / 说明（可选）</span><input id="m-scope" type="text" value="' + esc(it.scope || '') + '" placeholder="这句口诀对应的知识点" /></label>' +
          '</div>' +
          '<datalist id="m-chapter-datalist">' + chapters.map(c => '<option value="' + esc(c) + '"></option>').join('') + '</datalist>' +
          '<div class="meta-line">' +
            '<span class="mono">ID: ' + esc(it.id) + '</span>' +
            '<span class="badge">原编号 #' + esc(num) + '</span>' +
            (locs.length ? '<span class="badge file">收录于 ' + locs.length + ' 处</span>' : '') +
          '</div>' +
          (locs.length ? '<details class="source-details"><summary>归属位置（只读，可在原始 JSON 中修改）</summary><pre>' + esc(locs.map(l => [l.subject || '', l.chapter || '', l.section || ''].filter(Boolean).join(' · ')).join('\n')) + '</pre></details>' : '') +
        '</section>' +
        '<section class="card">' +
          '<div class="card-title">口诀内容 <span class="count" id="m-block-count"></span></div>' +
          '<p class="hint">「口诀对照」= 左侧记忆口诀 → 右侧对应含义；「说明」= 普通文字段落。可添加、删除、上下移动内容块。</p>' +
          '<div id="m-blocks"></div>' +
          '<div class="block-add"><button type="button" class="btn small" id="btn-add-mapping">＋ 口诀对照</button><button type="button" class="btn small" id="btn-add-text">＋ 说明段落</button></div>' +
        '</section>' +
      '</div>' +
      '<div id="editor-json" hidden>' +
        '<section class="card">' +
          '<div class="card-title">原始 JSON（整条口诀）</div>' +
          '<p class="hint">直接编辑该口诀的完整 JSON。切回表单或保存时会解析并校验；aliases、locations 等字段也会原样保留。</p>' +
          '<textarea id="json-text" spellcheck="false"></textarea>' +
        '</section>' +
      '</div>'
    $('#btn-back').addEventListener('click', goBackFromEditor)
    $('#btn-json').addEventListener('click', toggleMnemonicJson)
    $('#btn-reset').addEventListener('click', resetMnemonic)
    $('#btn-save').addEventListener('click', saveMnemonic)
    $('#m-title').addEventListener('input', e => { ed.item.title = e.target.value; updateDirty() })
    $('#m-chapter').addEventListener('input', e => { ed.item.chapter = e.target.value; updateDirty() })
    $('#m-section').addEventListener('input', e => { ed.item.section = e.target.value; updateDirty() })
    $('#m-scope').addEventListener('input', e => { ed.item.scope = e.target.value; updateDirty() })
    $('#btn-add-mapping').addEventListener('click', () => addMnemonicBlock('mapping'))
    $('#btn-add-text').addEventListener('click', () => addMnemonicBlock('text'))
    renderMnemonicBlocks()
    updateDirty()
  }

  function renderMnemonicBlocks() {
    const ed = state.mEditing
    if (!ed) return
    const it = ed.item
    const list = $('#m-blocks')
    if (!list) return
    if (!Array.isArray(it.blocks)) it.blocks = []
    const count = $('#m-block-count')
    if (count) count.textContent = it.blocks.length + ' 块'
    list.innerHTML = ''
    it.blocks.forEach((block, bi) => {
      if (!block || typeof block !== 'object' || Array.isArray(block)) { block = { kind: 'text', parts: [{ text: '' }] }; it.blocks[bi] = block }
      if (!Array.isArray(block.parts) || !block.parts.length) block.parts = [{ text: '' }]
      block.parts.forEach((p, pi) => { if (!p || typeof p !== 'object') block.parts[pi] = { text: '' } })
      const isMapping = block.kind === 'mapping'
      const standardMapping = isMapping && block.parts.length === 3 && block.parts[1].text === ' → '
      const card = document.createElement('div')
      card.className = 'block-card'
      const head = document.createElement('div')
      head.className = 'block-head'
      head.innerHTML =
        '<span class="block-badge' + (isMapping ? '' : ' text') + '">' + (isMapping ? '口诀对照' : '说明') + ' ' + (bi + 1) + '</span>' +
        '<span class="grow"></span>' +
        '<button type="button" class="icon-btn move-up" title="上移"' + (bi === 0 ? ' disabled' : '') + '>↑</button>' +
        '<button type="button" class="icon-btn move-down" title="下移"' + (bi === it.blocks.length - 1 ? ' disabled' : '') + '>↓</button>' +
        '<button type="button" class="icon-btn del-block" title="删除该内容块">✕ 删除</button>'
      head.querySelector('.move-up').addEventListener('click', () => moveMnemonicBlock(bi, -1))
      head.querySelector('.move-down').addEventListener('click', () => moveMnemonicBlock(bi, 1))
      head.querySelector('.del-block').addEventListener('click', () => deleteMnemonicBlock(bi))
      card.appendChild(head)
      if (standardMapping) {
        const row = document.createElement('div')
        row.className = 'map-row'
        row.innerHTML =
          '<textarea class="opt-label map-key" rows="1" placeholder="口诀 / 关键词">' + esc(block.parts[0].text || '') + '</textarea>' +
          '<span class="map-arrow">→</span>' +
          '<textarea class="opt-label map-val" rows="1" placeholder="对应含义">' + esc(block.parts[2].text || '') + '</textarea>'
        const keyEl = row.querySelector('.map-key')
        const valEl = row.querySelector('.map-val')
        keyEl.addEventListener('input', () => { block.parts[0].text = keyEl.value; autoGrow(keyEl); updateDirty() })
        valEl.addEventListener('input', () => { block.parts[2].text = valEl.value; autoGrow(valEl); updateDirty() })
        card.appendChild(row)
      } else if (isMapping || block.parts.length > 1) {
        block.parts.forEach((part, pi) => {
          const row = document.createElement('div')
          row.className = 'part-row'
          row.innerHTML = '<span class="part-idx">#' + (pi + 1) + '</span><textarea class="opt-label" rows="1" placeholder="片段 ' + (pi + 1) + ' 文本">' + esc(part.text || '') + '</textarea>'
          const ta = row.querySelector('.opt-label')
          ta.addEventListener('input', () => { part.text = ta.value; autoGrow(ta); updateDirty() })
          card.appendChild(row)
        })
      } else {
        const ta = document.createElement('textarea')
        ta.className = 'stem-text'
        ta.rows = 2
        ta.placeholder = '说明文字'
        ta.value = block.parts[0].text || ''
        ta.addEventListener('input', () => { block.parts[0].text = ta.value; autoGrow(ta); updateDirty() })
        card.appendChild(ta)
      }
      list.appendChild(card)
      card.querySelectorAll('textarea').forEach(autoGrow)
    })
  }

  function addMnemonicBlock(kind) {
    const ed = state.mEditing
    if (!ed) return
    const it = ed.item
    if (!Array.isArray(it.blocks)) it.blocks = []
    if (kind === 'mapping') it.blocks.push({ kind: 'mapping', parts: [{ text: '', color: 'blue', bold: true }, { text: ' → ' }, { text: '', color: 'red' }] })
    else it.blocks.push({ kind: 'text', parts: [{ text: '' }] })
    renderMnemonicBlocks()
    updateDirty()
    const cards = $('#m-blocks').querySelectorAll('.block-card')
    const last = cards[cards.length - 1]
    if (last) {
      last.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
      const firstInput = last.querySelector('textarea')
      if (firstInput) firstInput.focus()
    }
  }

  function moveMnemonicBlock(bi, delta) {
    const ed = state.mEditing
    if (!ed) return
    const arr = ed.item.blocks
    const to = bi + delta
    if (!Array.isArray(arr) || to < 0 || to >= arr.length) return
    const moved = arr.splice(bi, 1)[0]
    arr.splice(to, 0, moved)
    renderMnemonicBlocks()
    updateDirty()
  }

  function deleteMnemonicBlock(bi) {
    const ed = state.mEditing
    if (!ed) return
    const arr = ed.item.blocks
    if (!Array.isArray(arr)) return
    if (arr.length <= 1) { toast('至少保留一个内容块', 'err'); return }
    if (!window.confirm('确定删除第 ' + (bi + 1) + ' 个内容块？')) return
    arr.splice(bi, 1)
    renderMnemonicBlocks()
    updateDirty()
  }

  function renderMnemonicEditorForm() {
    const ed = state.mEditing
    if (!ed) return
    const it = ed.item
    const t = $('#m-title'); if (t) t.value = it.title || ''
    const c = $('#m-chapter'); if (c) c.value = it.chapter || ''
    const s = $('#m-section'); if (s) s.value = it.section || ''
    const sc = $('#m-scope'); if (sc) sc.value = it.scope || ''
    renderMnemonicBlocks()
  }

  function toggleMnemonicJson() {
    const ed = state.mEditing
    if (!ed) return
    if (!ed.jsonMode) {
      $('#json-text').value = JSON.stringify(ed.item, null, 2)
      ed.jsonMode = true
      $('#editor-form').hidden = true
      $('#editor-json').hidden = false
      $('#btn-json').textContent = '返回表单编辑'
    } else {
      try {
        const parsed = JSON.parse($('#json-text').value)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('最外层必须是一个 JSON 对象')
        const err = clientValidateMnemonic(parsed, ed.originalId)
        if (err) throw new Error(err)
        ed.item = parsed
        ed.jsonMode = false
        showEditorError('')
        $('#editor-form').hidden = false
        $('#editor-json').hidden = true
        $('#btn-json').textContent = '编辑原始 JSON'
        renderMnemonicEditorForm()
        updateDirty()
      } catch (e) {
        showEditorError('JSON 解析失败：' + e.message)
      }
    }
  }

  function resetMnemonic() {
    const ed = state.mEditing
    if (!ed) return
    if (!isDirty()) { toast('当前没有未保存的修改'); return }
    if (!window.confirm('放弃当前修改并恢复为上次保存的内容？')) return
    ed.item = JSON.parse(ed.snapshot)
    ed.jsonMode = false
    showEditorError('')
    $('#editor-form').hidden = false
    $('#editor-json').hidden = true
    $('#btn-json').textContent = '编辑原始 JSON'
    renderMnemonicEditorForm()
    updateDirty()
  }

  function normalizeMnemonic(item) {
    const copy = JSON.parse(JSON.stringify(item))
    if (copy.scope === '') delete copy.scope
    return copy
  }

  function clientValidateMnemonic(item, originalId) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return '口诀必须是一个 JSON 对象'
    if (typeof item.id !== 'string' || !item.id) return '口诀缺少 id'
    if (originalId && item.id !== originalId) return '不允许修改口诀 id'
    for (const pair of [['subject', '学科'], ['chapter', '章节'], ['section', '小节'], ['title', '标题']]) {
      if (typeof item[pair[0]] !== 'string') return pair[1] + '必须是字符串'
    }
    if (!item.title.trim()) return '标题不能为空'
    if (item.scope !== undefined && typeof item.scope !== 'string') return '适用范围必须是字符串'
    if (item.locations !== undefined && !Array.isArray(item.locations)) return 'locations 必须是数组'
    if (!Array.isArray(item.blocks) || item.blocks.length === 0) return '至少需要一个口诀内容块'
    for (let i = 0; i < item.blocks.length; i++) {
      const b = item.blocks[i]
      const no = '第 ' + (i + 1) + ' 块'
      if (!b || typeof b !== 'object' || Array.isArray(b)) return no + '格式错误'
      if (b.kind !== 'text' && b.kind !== 'mapping') return no + '的 kind 只能是 text 或 mapping'
      if (!Array.isArray(b.parts) || b.parts.length === 0) return no + '缺少 parts'
      for (let j = 0; j < b.parts.length; j++) {
        const p = b.parts[j]
        if (!p || typeof p !== 'object' || Array.isArray(p)) return no + '第 ' + (j + 1) + ' 个片段格式错误'
        if (typeof p.text !== 'string') return no + '第 ' + (j + 1) + ' 个片段的 text 必须是字符串'
      }
    }
    return null
  }

  async function saveMnemonic() {
    const ed = state.mEditing
    if (!ed || state.saving) return
    showEditorError('')
    let rawItem = ed.item
    if (ed.jsonMode) {
      try {
        rawItem = JSON.parse($('#json-text').value)
      } catch (e) {
        showEditorError('JSON 解析失败，未保存：' + e.message)
        return
      }
    }
    const payload = normalizeMnemonic(rawItem)
    const err = clientValidateMnemonic(payload, ed.originalId)
    if (err) {
      showEditorError('无法保存：' + err)
      toast('无法保存：' + err, 'err')
      return
    }
    state.saving = true
    setSaveBusy(true)
    try {
      const resp = await api('/api/mnemonic', { method: 'PUT', body: { id: ed.id, item: payload } })
      ed.item = resp.item
      ed.snapshot = JSON.stringify(resp.item)
      ed.index = resp.index
      if (ed.jsonMode) $('#json-text').value = JSON.stringify(resp.item, null, 2)
      else renderMnemonicEditorForm()
      updateDirty()
      toast('已保存 ✓（备份：' + resp.backup + '）', 'ok')
      refreshOverview()
    } catch (e) {
      showEditorError('保存失败：' + e.message)
      toast('保存失败：' + e.message, 'err')
    } finally {
      state.saving = false
      setSaveBusy(false)
    }
  }

  // ================= 数字填空编辑器 =================

  async function openNumber(id, opts) {
    opts = opts || {}
    if (!confirmLeaveEditing()) return 'cancel'
    let data
    try {
      data = await api('/api/number?id=' + encodeURIComponent(id))
    } catch (e) {
      toast('打开失败：' + e.message, 'err')
      return false
    }
    clearEditing()
    const item = data.item
    state.nEditing = { id: item.id, index: data.index, originalId: item.id, item, snapshot: JSON.stringify(item), jsonMode: false }
    state.view = 'number'
    if (!opts.keepBrowse) alignBrowseForItem('numbers', item)
    setRouteHash('#/n/' + encodeURIComponent(item.id))
    renderClassbar()
    renderSidebar()
    updateSearchPlaceholder()
    renderNumberEditor()
    return true
  }

  function renderNumberEditor() {
    const ed = state.nEditing
    if (!ed) { renderBrowse(); return }
    const it = ed.item
    const ov = state.overview
    const sm = subjectMeta(it.subject)
    const chapters = []
    if (ov && ov.numbers.bySubject[it.subject]) {
      for (const c of ov.numbers.bySubject[it.subject].chapters) chapters.push(c.name)
    }
    if (it.chapter && !chapters.includes(it.chapter)) chapters.push(it.chapter)
    const cats = ((ov && ov.numbers.categories) || []).map(c => c.name)
    if (it.category && !cats.includes(it.category)) cats.push(it.category)
    const src = it.source && typeof it.source === 'object' ? it.source : null
    const srcText = src
      ? [
          src.file ? '讲义：' + src.file : '',
          Array.isArray(src.pages) && src.pages.length ? '页码：第 ' + src.pages.join('、') + ' 页' : '',
          src.lecture != null ? '讲次：第 ' + src.lecture + ' 讲' : '',
          Array.isArray(src.images) && src.images.length ? '配图：' + src.images.length + ' 张' : '',
        ].filter(Boolean).join('\n')
      : ''
    const extras = []
    if (Array.isArray(it.hints) && it.hints.length) extras.push('记忆提示 ' + it.hints.length + ' 处')
    if (Array.isArray(it.layout) && it.layout.length) extras.push('含表格/分段排版')
    if (it.answerRevision != null) extras.push('答案修订 r' + it.answerRevision)
    const blankCount = Array.isArray(it.blanks) ? it.blanks.length : 0
    mainInner().innerHTML =
      '<div class="editor-top">' +
        '<button class="btn ghost" id="btn-back">← 返回列表</button>' +
        '<div class="ed-crumb">' +
          '<span>数字填空</span><span class="crumb-sep">/</span>' +
          '<span>' + esc(sm.label) + (it.chapter ? ' · ' + esc(it.chapter) : '') + '</span>' +
          '<span class="crumb-sep">/</span><span class="crumb-id">' + esc(it.id) + '</span>' +
        '</div>' +
        '<div class="ed-actions">' +
          '<span id="dirty-flag" class="dirty-flag" hidden>● 未保存</span>' +
          '<button class="btn" id="btn-json">编辑原始 JSON</button>' +
          '<button class="btn" id="btn-reset">重置</button>' +
          '<button class="btn primary" id="btn-save">保存 <kbd>Ctrl+S</kbd></button>' +
        '</div>' +
      '</div>' +
      '<div id="editor-error" class="error-bar" hidden></div>' +
      '<div id="editor-form">' +
        '<section class="card">' +
          '<div class="card-title">基本信息</div>' +
          '<div class="form-grid">' +
            '<label class="field"><span>标题</span><input id="n-title" type="text" value="' + esc(it.title || '') + '" placeholder="标题" /></label>' +
            '<label class="field"><span>章节</span><input id="n-chapter" type="text" list="n-chapter-datalist" value="' + esc(it.chapter || '') + '" placeholder="如：COPD" /></label>' +
            '<label class="field"><span>小节</span><input id="n-section" type="text" value="' + esc(it.section || '') + '" placeholder="讲义小节" /></label>' +
            '<label class="field"><span>类别</span><input id="n-category" type="text" list="n-category-datalist" value="' + esc(it.category || '') + '" placeholder="如：诊断与其他数字" /></label>' +
          '</div>' +
          '<datalist id="n-chapter-datalist">' + chapters.map(c => '<option value="' + esc(c) + '"></option>').join('') + '</datalist>' +
          '<datalist id="n-category-datalist">' + cats.map(c => '<option value="' + esc(c) + '"></option>').join('') + '</datalist>' +
          '<div class="meta-line">' +
            '<span class="mono">ID: ' + esc(it.id) + '</span>' +
            '<span class="badge" id="n-meta-blanks">' + blankCount + ' 个空</span>' +
            extras.map(x => '<span class="badge file">' + esc(x) + '</span>').join('') +
          '</div>' +
          (srcText ? '<details class="source-details"><summary>来源讲义（只读）</summary><pre>' + esc(srcText) + '</pre></details>' : '') +
        '</section>' +
        '<section class="card">' +
          '<div class="card-title">内容与填空 <span class="count" id="n-blank-count"></span></div>' +
          '<p class="hint">蓝色下划线处为填空答案，可直接修改答案；保存时会自动同步原文与所有偏移位置（含记忆提示、表格排版）。需要修改题干正文时请使用「编辑原始 JSON」。</p>' +
          '<div class="num-text" id="num-text"></div>' +
        '</section>' +
      '</div>' +
      '<div id="editor-json" hidden>' +
        '<section class="card">' +
          '<div class="card-title">原始 JSON（整条数字考点）</div>' +
          '<p class="hint">直接编辑完整 JSON。blanks 的 start / end 必须与 text 中对应片段一致，保存时会严格校验；source、layout、hints 等字段也会原样保留。</p>' +
          '<textarea id="json-text" spellcheck="false"></textarea>' +
        '</section>' +
      '</div>'
    $('#btn-back').addEventListener('click', goBackFromEditor)
    $('#btn-json').addEventListener('click', toggleNumberJson)
    $('#btn-reset').addEventListener('click', resetNumber)
    $('#btn-save').addEventListener('click', saveNumber)
    $('#n-title').addEventListener('input', e => { ed.item.title = e.target.value; updateDirty() })
    $('#n-chapter').addEventListener('input', e => { ed.item.chapter = e.target.value; updateDirty() })
    $('#n-section').addEventListener('input', e => { ed.item.section = e.target.value; updateDirty() })
    $('#n-category').addEventListener('input', e => { ed.item.category = e.target.value; updateDirty() })
    renderNumericText()
    updateDirty()
  }

  function renderNumericText() {
    const ed = state.nEditing
    if (!ed) return
    const it = ed.item
    const box = $('#num-text')
    if (!box) return
    box.innerHTML = ''
    const text = typeof it.text === 'string' ? it.text : ''
    const blanks = Array.isArray(it.blanks) ? it.blanks : []
    const countEl = $('#n-blank-count')
    if (countEl) countEl.textContent = blanks.length + ' 个空'
    const metaBlanks = $('#n-meta-blanks')
    if (metaBlanks) metaBlanks.textContent = blanks.length + ' 个空'
    let cur = 0
    blanks.forEach((b, bi) => {
      const start = b && Number.isInteger(b.start) ? b.start : cur
      const end = b && Number.isInteger(b.end) ? b.end : start
      if (start > cur) box.appendChild(document.createTextNode(text.slice(cur, start)))
      const input = document.createElement('input')
      input.type = 'text'
      input.className = 'num-blank-input'
      input.dataset.bi = String(bi)
      input.value = typeof b.answer === 'string' ? b.answer : ''
      input.title = '第 ' + (bi + 1) + ' 空'
      input.setAttribute('aria-label', '第 ' + (bi + 1) + ' 空答案')
      const sizeInput = () => { input.style.width = Math.max(3, input.value.length + 2) + 'ch' }
      sizeInput()
      input.addEventListener('input', () => {
        b.answer = input.value
        input.classList.remove('invalid')
        sizeInput()
        updateDirty()
      })
      box.appendChild(input)
      cur = Math.max(cur, end)
    })
    if (cur < text.length) box.appendChild(document.createTextNode(text.slice(cur)))
  }

  function applyNumericAnswerEdits(item) {
    const copy = JSON.parse(JSON.stringify(item))
    const blanks = Array.isArray(copy.blanks) ? copy.blanks : []
    const order = blanks.map((b, i) => i).sort((a, b) => blanks[b].start - blanks[a].start)
    const mapPos = (pos, s, e, newLen) => {
      if (pos <= s) return pos
      if (pos >= e) return pos + (newLen - (e - s))
      return s + Math.min(pos - s, newLen)
    }
    for (const idx of order) {
      const b = copy.blanks[idx]
      const newAns = String(b.answer)
      if (copy.text.slice(b.start, b.end) === newAns) continue
      const newLen = newAns.length
      copy.text = copy.text.slice(0, b.start) + newAns + copy.text.slice(b.end)
      copy.blanks.forEach((other, oi) => {
        if (oi === idx) return
        other.start = mapPos(other.start, b.start, b.end, newLen)
        other.end = mapPos(other.end, b.start, b.end, newLen)
      })
      if (Array.isArray(copy.hints)) {
        for (const h of copy.hints) {
          if (!h) continue
          h.start = mapPos(h.start, b.start, b.end, newLen)
          h.end = mapPos(h.end, b.start, b.end, newLen)
        }
      }
      if (Array.isArray(copy.layout)) {
        for (const block of copy.layout) {
          if (!block || typeof block !== 'object') continue
          if (Number.isInteger(block.start)) block.start = mapPos(block.start, b.start, b.end, newLen)
          if (Number.isInteger(block.end)) block.end = mapPos(block.end, b.start, b.end, newLen)
          if (block.type === 'table' && Array.isArray(block.rows)) {
            for (const row of block.rows) {
              if (!Array.isArray(row)) continue
              for (const cell of row) {
                if (cell && Array.isArray(cell.ranges)) {
                  for (const r of cell.ranges) {
                    if (Array.isArray(r)) {
                      r[0] = mapPos(r[0], b.start, b.end, newLen)
                      r[1] = mapPos(r[1], b.start, b.end, newLen)
                    }
                  }
                }
              }
            }
          }
        }
      }
      b.end = b.start + newLen
    }
    return copy
  }

  function renderNumberEditorForm() {
    const ed = state.nEditing
    if (!ed) return
    const it = ed.item
    const t = $('#n-title'); if (t) t.value = it.title || ''
    const c = $('#n-chapter'); if (c) c.value = it.chapter || ''
    const s = $('#n-section'); if (s) s.value = it.section || ''
    const cat = $('#n-category'); if (cat) cat.value = it.category || ''
    renderNumericText()
  }

  function toggleNumberJson() {
    const ed = state.nEditing
    if (!ed) return
    if (!ed.jsonMode) {
      try {
        $('#json-text').value = JSON.stringify(applyNumericAnswerEdits(ed.item), null, 2)
      } catch (e) {
        showEditorError('无法生成 JSON：' + e.message)
        return
      }
      ed.jsonMode = true
      $('#editor-form').hidden = true
      $('#editor-json').hidden = false
      $('#btn-json').textContent = '返回表单编辑'
    } else {
      try {
        const parsed = JSON.parse($('#json-text').value)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('最外层必须是一个 JSON 对象')
        const err = clientValidateNumeric(parsed, ed.originalId)
        if (err) throw new Error(err)
        ed.item = parsed
        ed.jsonMode = false
        showEditorError('')
        $('#editor-form').hidden = false
        $('#editor-json').hidden = true
        $('#btn-json').textContent = '编辑原始 JSON'
        renderNumberEditorForm()
        updateDirty()
      } catch (e) {
        showEditorError('JSON 解析失败：' + e.message)
      }
    }
  }

  function resetNumber() {
    const ed = state.nEditing
    if (!ed) return
    if (!isDirty()) { toast('当前没有未保存的修改'); return }
    if (!window.confirm('放弃当前修改并恢复为上次保存的内容？')) return
    ed.item = JSON.parse(ed.snapshot)
    ed.jsonMode = false
    showEditorError('')
    $('#editor-form').hidden = false
    $('#editor-json').hidden = true
    $('#btn-json').textContent = '编辑原始 JSON'
    renderNumberEditorForm()
    updateDirty()
  }

  function clientValidateNumeric(item, originalId) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return '条目必须是一个 JSON 对象'
    if (typeof item.id !== 'string' || !item.id) return '条目缺少 id'
    if (originalId && item.id !== originalId) return '不允许修改条目 id'
    for (const pair of [['subject', '学科'], ['chapter', '章节'], ['section', '小节'], ['title', '标题'], ['category', '类别'], ['text', '内容']]) {
      if (typeof item[pair[0]] !== 'string') return pair[1] + '必须是字符串'
    }
    if (!item.text.trim()) return '内容不能为空'
    if (!Array.isArray(item.blanks) || item.blanks.length === 0) return '至少需要一个填空'
    const len = item.text.length
    let prevEnd = 0
    for (let i = 0; i < item.blanks.length; i++) {
      const b = item.blanks[i]
      const no = '第 ' + (i + 1) + ' 空'
      if (!b || typeof b !== 'object' || Array.isArray(b)) return no + '格式错误'
      if (!Number.isInteger(b.start) || !Number.isInteger(b.end)) return no + '的 start / end 必须是整数'
      if (b.start < 0 || b.end > len || b.start >= b.end) return no + '的范围超出原文范围'
      if (b.start < prevEnd) return no + '与前面的空重叠或未按顺序排列'
      if (typeof b.answer !== 'string' || !b.answer) return no + '的 answer 不能为空'
      if (item.text.slice(b.start, b.end) !== b.answer) return no + '的 answer 与原文 [' + b.start + ', ' + b.end + ') 不一致（原文为 "' + item.text.slice(b.start, b.end) + '"）'
      prevEnd = b.end
    }
    const okRange = (s, e) => Number.isInteger(s) && Number.isInteger(e) && s >= 0 && e <= len && s <= e
    if (item.hints !== undefined) {
      if (!Array.isArray(item.hints)) return 'hints 必须是数组'
      for (let i = 0; i < item.hints.length; i++) {
        const h = item.hints[i]
        if (!h || !okRange(h.start, h.end)) return '第 ' + (i + 1) + ' 个提示（hints）的范围超出原文'
      }
    }
    if (item.layout !== undefined) {
      if (!Array.isArray(item.layout)) return 'layout 必须是数组'
      for (let i = 0; i < item.layout.length; i++) {
        const block = item.layout[i]
        const no = '第 ' + (i + 1) + ' 个排版块'
        if (!block || typeof block !== 'object' || Array.isArray(block)) return no + '格式错误'
        if (!okRange(block.start, block.end)) return no + '的 start / end 范围超出原文'
        if (block.type === 'table') {
          if (!Array.isArray(block.rows)) return no + '缺少 rows'
          for (const row of block.rows) {
            if (!Array.isArray(row)) return no + '的 rows 格式错误'
            for (const cell of row) {
              if (!cell || typeof cell !== 'object' || Array.isArray(cell)) return no + '的单元格格式错误'
              if (cell.ranges === undefined) continue
              if (!Array.isArray(cell.ranges)) return no + '的单元格 ranges 格式错误'
              for (const r of cell.ranges) {
                if (!Array.isArray(r) || !okRange(r[0], r[1])) return no + '的单元格 range 范围超出原文'
              }
            }
          }
        }
      }
    }
    if (item.source !== undefined && (!item.source || typeof item.source !== 'object' || Array.isArray(item.source))) return 'source 格式错误'
    return null
  }

  async function saveNumber() {
    const ed = state.nEditing
    if (!ed || state.saving) return
    showEditorError('')
    let rawItem
    if (ed.jsonMode) {
      try {
        rawItem = JSON.parse($('#json-text').value)
      } catch (e) {
        showEditorError('JSON 解析失败，未保存：' + e.message)
        return
      }
    } else {
      const blanks = Array.isArray(ed.item.blanks) ? ed.item.blanks : []
      const emptyIdx = []
      blanks.forEach((b, i) => { if (!b || typeof b.answer !== 'string' || !b.answer.trim()) emptyIdx.push(i) })
      if (emptyIdx.length) {
        const msg = '第 ' + emptyIdx.map(i => i + 1).join('、') + ' 空的答案不能为空'
        showEditorError('无法保存：' + msg)
        toast('无法保存：' + msg, 'err')
        const box = $('#num-text')
        if (box) box.querySelectorAll('.num-blank-input').forEach(inp => inp.classList.toggle('invalid', emptyIdx.includes(Number(inp.dataset.bi))))
        return
      }
      rawItem = applyNumericAnswerEdits(ed.item)
    }
    const payload = JSON.parse(JSON.stringify(rawItem))
    const err = clientValidateNumeric(payload, ed.originalId)
    if (err) {
      showEditorError('无法保存：' + err)
      toast('无法保存：' + err, 'err')
      if (!ed.jsonMode) {
        const box = $('#num-text')
        if (box) box.querySelectorAll('.num-blank-input').forEach(inp => inp.classList.toggle('invalid', !inp.value.trim()))
      }
      return
    }
    state.saving = true
    setSaveBusy(true)
    try {
      const resp = await api('/api/number', { method: 'PUT', body: { id: ed.id, item: payload } })
      ed.item = resp.item
      ed.snapshot = JSON.stringify(resp.item)
      ed.index = resp.index
      if (ed.jsonMode) $('#json-text').value = JSON.stringify(resp.item, null, 2)
      else renderNumberEditorForm()
      updateDirty()
      toast('已保存 ✓（备份：' + resp.backup + '）', 'ok')
      refreshOverview()
    } catch (e) {
      showEditorError('保存失败：' + e.message)
      toast('保存失败：' + e.message, 'err')
    } finally {
      state.saving = false
      setSaveBusy(false)
    }
  }

  // ================= 全局搜索 =================

  function highlight(text, term) {
    if (!term) return esc(text)
    const lower = String(text).toLowerCase()
    const t = String(term).toLowerCase()
    let out = ''
    let i = 0
    while (true) {
      const p = lower.indexOf(t, i)
      if (p === -1) { out += esc(text.slice(i)); break }
      out += esc(text.slice(i, p)) + '<mark>' + esc(text.slice(p, p + t.length)) + '</mark>'
      i = p + t.length
    }
    return out
  }

  function searchType() {
    const t = state.browse.type
    return t === 'mnemonics' ? 'mnemonics' : t === 'numbers' ? 'numbers' : 'questions'
  }

  let searchSeq = 0
  async function runGlobalSearch() {
    const input = $('#global-search')
    const q = input.value.trim()
    if (!q) {
      if (state.view === 'search') leaveSearch()
      return
    }
    if (!confirmLeaveEditing()) {
      input.value = ''
      return
    }
    clearEditing()
    const type = searchType()
    state.view = 'search'
    state.search = { query: q, type, results: null, total: 0, loading: true }
    renderSidebar()
    mainInner().innerHTML = '<div class="loading">正在搜索 “' + esc(q) + '” …</div>'
    const seq = ++searchSeq
    try {
      const data = await api('/api/search?q=' + encodeURIComponent(q) + '&type=' + type)
      if (seq !== searchSeq || state.view !== 'search') return
      state.search = { query: q, type, results: data.results || [], total: data.total || 0, loading: false }
      renderSearchResults()
    } catch (e) {
      if (seq !== searchSeq || state.view !== 'search') return
      mainInner().innerHTML = '<div class="error-bar"><span>搜索失败：' + esc(e.message) + '</span></div>'
    }
  }

  function renderSearchResults() {
    const s = state.search
    const results = s.results || []
    const typeLabel = s.type === 'mnemonics' ? '速记口诀' : s.type === 'numbers' ? '数字考点' : '题目'
    let html =
      '<div class="page-head">' +
        '<div><h1>搜索：' + esc(s.query) + '</h1>' +
        '<div class="sub">在' + typeLabel + '中搜索 · 共 ' + s.total + ' 条结果' + (s.total > results.length ? '（显示前 ' + results.length + ' 条，可增加关键词缩小范围）' : '') + '</div></div>' +
        '<button class="btn ghost" id="btn-leave-search">← 返回列表</button>' +
      '</div>'
    if (!results.length) {
      html += '<div class="loading">没有找到匹配的' + typeLabel + '</div>'
    } else if (s.type === 'mnemonics') {
      for (const r of results) {
        html += '<button class="sr-item" data-id="' + esc(r.id) + '">' +
          '<div class="sr-top">' +
            '<span class="badge">' + esc(r.subjectLabel) + '</span>' +
            (r.chapter ? '<span class="badge topic">' + esc(r.chapter) + '</span>' : '') +
            (r.section ? '<span class="badge sec">' + esc(r.section) + '</span>' : '') +
            '<span class="sr-id">#' + esc(r.number != null ? r.number : '') + ' · ' + esc(r.id) + '</span>' +
          '</div>' +
          (r.title ? '<div class="sr-title">' + highlight(r.title, r.term) + '</div>' : '') +
          (r.snippet ? '<div class="sr-snippet">' + highlight(r.snippet, r.term) + '</div>' : '') +
          '<div class="sr-where">命中：' + esc(r.where || '内容') + '</div>' +
        '</button>'
      }
    } else if (s.type === 'numbers') {
      for (const r of results) {
        html += '<button class="sr-item" data-id="' + esc(r.id) + '">' +
          '<div class="sr-top">' +
            '<span class="badge">' + esc(r.subjectLabel) + '</span>' +
            (r.chapter ? '<span class="badge topic">' + esc(r.chapter) + '</span>' : '') +
            (r.category ? '<span class="badge kind">' + esc(r.category) + '</span>' : '') +
            '<span class="sr-id">' + esc(r.id) + '</span>' +
          '</div>' +
          (r.title ? '<div class="sr-title">' + highlight(r.title, r.term) + '</div>' : '') +
          (r.snippet ? '<div class="sr-snippet">' + highlight(r.snippet, r.term) + '</div>' : '') +
          '<div class="sr-where">命中：' + esc(r.where || '内容') + (r.section ? ' · 小节：' + esc(r.section) : '') + '</div>' +
        '</button>'
      }
    } else {
      for (const r of results) {
        html += '<button class="sr-item" data-file="' + esc(r.file) + '" data-index="' + r.index + '" data-subject="' + esc(r.subject || '') + '" data-topic="' + esc(r.topic || '') + '">' +
          '<div class="sr-top">' +
            '<span class="badge">' + esc(r.subjectLabel) + '</span>' +
            '<span class="badge topic">' + esc(r.fileLabel) + '</span>' +
            (r.kindLabel ? '<span class="badge kind">' + esc(r.kindLabel) + '</span>' : '') +
            '<span class="sr-file">' + esc(r.file) + '</span>' +
            '<span class="sr-id">' + esc(r.id) + '</span>' +
          '</div>' +
          (r.title ? '<div class="sr-title">' + highlight(r.title, r.term) + '</div>' : '') +
          (r.snippet ? '<div class="sr-snippet">' + highlight(r.snippet, r.term) + '</div>' : '') +
          '<div class="sr-where">命中：' + esc(r.where || '内容') + (r.topic ? ' · 主题：' + esc(r.topic) : '') + ' · ' + r.stemCount + ' 小题</div>' +
        '</button>'
      }
    }
    mainInner().innerHTML = html
    const leave = $('#btn-leave-search')
    if (leave) leave.addEventListener('click', leaveSearch)
    if (s.type === 'mnemonics') {
      mainInner().querySelectorAll('.sr-item').forEach(item => item.addEventListener('click', () => openMnemonic(item.dataset.id)))
    } else if (s.type === 'numbers') {
      mainInner().querySelectorAll('.sr-item').forEach(item => item.addEventListener('click', () => openNumber(item.dataset.id)))
    } else {
      mainInner().querySelectorAll('.sr-item').forEach(item => item.addEventListener('click', () => {
        const file = item.dataset.file
        const subject = item.dataset.subject || state.browse.subject
        const topic = item.dataset.topic || ''
        const ov = state.overview
        const qs = ov && ov.questions.bySubject[subject]
        state.browse = { type: 'questions', subject, topic: qs && qs.topics.some(t => t.name === topic) ? topic : '', test: '', kind: '', query: '' }
        resetListFilters()
        openGroup(file, Number(item.dataset.index))
      }))
    }
  }

  function leaveSearch() {
    const input = $('#global-search')
    if (input) input.value = ''
    if (state.view === 'search') {
      clearEditing()
      renderBrowse()
    }
  }

  // ================= 上传到 GitHub =================

  const ghState = {
    loading: false,
    uploading: false,
    config: { repoUrl: '', branch: 'main' },
    files: [],
    lastUpload: null,
  }

  function ghRepoDisplay(webUrl) {
    const m = String(webUrl || '').match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/i)
    return m ? m[1] + '/' + m[2] : String(webUrl || '')
  }

  function ghLink(webUrl, branch, text) {
    if (!/^https?:\/\//i.test(webUrl || '')) return esc(text || webUrl || '')
    const encoded = String(branch || 'main').split('/').map(encodeURIComponent).join('/')
    return '<a href="' + esc(webUrl + '/tree/' + encoded) + '" target="_blank" rel="noreferrer">' + esc(text || webUrl) + '</a>'
  }

  function renderGithubFiles() {
    const box = $('#gh-files')
    $('#gh-file-count').textContent = ghState.files.length ? '（' + ghState.files.length + '）' : ''
    if (!ghState.files.length) {
      box.innerHTML = '<div class="gh-empty">暂无修改过的题目文件。先在编辑器里修改并保存题目，再回来上传。</div>'
      return
    }
    const labels = { modified: '已修改', added: '新增', deleted: '已删除' }
    box.innerHTML = ghState.files.map(f =>
      '<div class="gh-file"><span class="fname">' + esc(f.file) + '</span>' +
      '<span class="fstatus badge' + (f.status === 'deleted' ? '' : ' ok') + '">' + esc(labels[f.status] || f.status) + '</span></div>'
    ).join('')
  }

  function renderGithubLast() {
    const el = $('#gh-last')
    const last = ghState.lastUpload
    if (!last || !last.webUrl) { el.innerHTML = ''; return }
    el.innerHTML = '上次上传：' + esc(last.atText || last.at || '') + ' → ' + ghLink(last.webUrl, last.branch, ghRepoDisplay(last.webUrl)) +
      '（分支 ' + esc(last.branch || 'main') + (last.commit ? '，提交 ' + esc(last.commit) : '') +
      (last.files && last.files.length ? '，' + last.files.length + ' 个文件' : '') + '）'
  }

  function updateGithubButton() {
    const btn = $('#gh-upload')
    const url = $('#gh-repo-url').value.trim()
    const files = ghState.files.length
    btn.disabled = ghState.uploading || ghState.loading || !url || !files
    btn.textContent = ghState.uploading ? '上传中…' : (files ? '上传 ' + files + ' 个文件' : '上传')
  }

  function setGithubBusy(busy) {
    ghState.uploading = busy
    ;['gh-close', 'gh-cancel', 'gh-repo-url', 'gh-branch'].forEach(id => { const el = $('#' + id); if (el) el.disabled = busy })
    updateGithubButton()
  }

  function showGithubResult(kind, html) {
    const box = $('#gh-result')
    if (!html) { box.hidden = true; box.innerHTML = ''; return }
    box.className = 'gh-msg ' + kind
    box.innerHTML = html
    box.hidden = false
  }

  async function refreshGithubStatus(fillInputs) {
    ghState.loading = true
    updateGithubButton()
    try {
      const data = await api('/api/github/status')
      ghState.config = data.config || { repoUrl: '', branch: 'main' }
      ghState.files = data.files || []
      ghState.lastUpload = data.lastUpload || null
      if (fillInputs) {
        $('#gh-repo-url').value = ghState.config.repoUrl || ''
        $('#gh-branch').value = ghState.config.branch || 'main'
      }
      if (data.filesError) {
        $('#gh-files').innerHTML = '<div class="gh-empty">读取修改文件失败：' + esc(data.filesError) + '</div>'
        $('#gh-file-count').textContent = ''
      } else {
        renderGithubFiles()
      }
      renderGithubLast()
    } catch (e) {
      $('#gh-files').innerHTML = '<div class="gh-empty">读取状态失败：' + esc(e.message) + '</div>'
      $('#gh-file-count').textContent = ''
    } finally {
      ghState.loading = false
      updateGithubButton()
    }
  }

  function openGithubModal() {
    showGithubResult('', '')
    $('#gh-repo-url').value = ghState.config.repoUrl || ''
    $('#gh-branch').value = ghState.config.branch || 'main'
    $('#gh-files').innerHTML = '<div class="gh-empty">正在读取修改…</div>'
    $('#gh-file-count').textContent = ''
    $('#gh-modal').hidden = false
    refreshGithubStatus(true)
    $('#gh-repo-url').focus()
  }

  function closeGithubModal() {
    if (ghState.uploading) return
    $('#gh-modal').hidden = true
  }

  async function doGithubUpload() {
    if (ghState.uploading) return
    const repoUrl = $('#gh-repo-url').value.trim()
    const branch = $('#gh-branch').value.trim() || 'main'
    showGithubResult('', '')
    setGithubBusy(true)
    try {
      const saved = await api('/api/github/config', { method: 'POST', body: { repoUrl, branch } })
      ghState.config = saved.config
      $('#gh-repo-url').value = saved.config.repoUrl
      $('#gh-branch').value = saved.config.branch
      const res = await api('/api/github/upload', { method: 'POST', body: {} })
      if (res.lastUpload) ghState.lastUpload = res.lastUpload
      if (res.changed) {
        showGithubResult('ok', '✓ ' + esc(res.message) + '<br>仓库：' + ghLink(res.webUrl, res.branch, ghRepoDisplay(res.webUrl)) +
          '<br>本次文件：' + esc((res.files || []).join('、')))
        toast('已上传 ' + (res.files || []).length + ' 个文件到 GitHub', 'ok')
      } else {
        showGithubResult('ok', '目标仓库已是最新，没有新的改动需要上传。<br>仓库：' + ghLink(res.webUrl, res.branch, ghRepoDisplay(res.webUrl)))
      }
      renderGithubLast()
      await refreshGithubStatus(false)
    } catch (e) {
      showGithubResult('err', '上传失败：' + esc(e.message))
    } finally {
      setGithubBusy(false)
    }
  }

  // ================= 事件绑定与路由 =================

  function saveActive() {
    if (state.view === 'editor' && state.editing) saveGroup()
    else if (state.view === 'mnemonic' && state.mEditing) saveMnemonic()
    else if (state.view === 'number' && state.nEditing) saveNumber()
  }

  async function routeFromHash() {
    const h = location.hash
    let m
    if ((m = h.match(/^#\/f\/([^/]+)\/(\d+)$/))) {
      const file = decodeURIComponent(m[1])
      const index = Number(m[2])
      if (!fileMeta(file)) return false
      if (state.view === 'editor' && state.editing && state.editing.file === file && state.editing.index === index) return true
      return await openGroup(file, index)
    }
    if ((m = h.match(/^#\/m\/(.+)$/))) {
      const id = decodeURIComponent(m[1])
      if (state.view === 'mnemonic' && state.mEditing && state.mEditing.id === id) return true
      return await openMnemonic(id)
    }
    if ((m = h.match(/^#\/n\/(.+)$/))) {
      const id = decodeURIComponent(m[1])
      if (state.view === 'number' && state.nEditing && state.nEditing.id === id) return true
      return await openNumber(id)
    }
    if ((m = h.match(/^#\/browse\/([a-z]+)\/([a-z]+)(?:\?(.*))?$/))) {
      if (readBrowseHash(m)) {
        renderBrowse()
        return true
      }
    }
    return false
  }

  function bindGlobal() {
    const search = $('#global-search')
    let searchTimer = null
    search.addEventListener('keydown', e => {
      if (e.key === 'Enter') {
        clearTimeout(searchTimer)
        runGlobalSearch()
      } else if (e.key === 'Escape') {
        search.value = ''
        if (state.view === 'search') leaveSearch()
        search.blur()
      }
    })
    search.addEventListener('input', () => {
      clearTimeout(searchTimer)
      const val = search.value.trim()
      if (!val) {
        if (state.view === 'search') leaveSearch()
        return
      }
      searchTimer = setTimeout(runGlobalSearch, 420)
    })

    document.addEventListener('keydown', e => {
      const mod = e.ctrlKey || e.metaKey
      if (e.key === 'Escape' && !$('#gh-modal').hidden) {
        closeGithubModal()
        return
      }
      if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        search.focus()
        search.select()
        return
      }
      if (mod && e.key.toLowerCase() === 's') {
        if (!$('#gh-modal').hidden) return
        if (state.view === 'editor' || state.view === 'mnemonic' || state.view === 'number') {
          e.preventDefault()
          saveActive()
        }
        return
      }
    })

    window.addEventListener('beforeunload', e => {
      if (isDirty()) {
        e.preventDefault()
        e.returnValue = ''
      }
    })

    window.addEventListener('hashchange', async () => {
      if (location.hash) {
        const res = await routeFromHash()
        if (res === false) renderBrowse()
      } else if (state.view !== 'browse') {
        if (confirmLeaveEditing()) {
          clearEditing()
          renderBrowse()
        }
      }
    })

    $('#btn-github').addEventListener('click', openGithubModal)
    $('#gh-close').addEventListener('click', closeGithubModal)
    $('#gh-cancel').addEventListener('click', closeGithubModal)
    $('#gh-upload').addEventListener('click', doGithubUpload)
    $('#gh-modal').addEventListener('click', e => { if (e.target === e.currentTarget) closeGithubModal() })
    $('#gh-repo-url').addEventListener('input', updateGithubButton)
    $('#gh-branch').addEventListener('input', updateGithubButton)
  }

  async function init() {
    bindGlobal()
    try {
      await loadOverview()
    } catch (e) {
      mainInner().innerHTML = '<div class="error-bar"><span>无法连接到编辑器服务：' + esc(e.message) + '</span></div>'
      return
    }
    if (location.hash) {
      const res = await routeFromHash()
      if (res === true) return
    }
    renderBrowse()
  }

  init()
})()
