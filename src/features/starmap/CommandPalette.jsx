import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { countBucket, trackUmamiEvent } from '../../observability/umamiTelemetry.js'
import { useSky } from './SkyProvider.jsx'
import { C, F, searchStarmap, starHref, stageRange } from './starmapData.js'
import styles from './CommandPalette.module.css'

function Mark({ text, query }) {
    const t = query.trim().split(/\s+/)[0]
    const k = t ? text.toLowerCase().indexOf(t.toLowerCase()) : -1
    if (k < 0) return text
    return <>{text.slice(0, k)}<mark>{text.slice(k, k + t.length)}</mark>{text.slice(k + t.length)}</>
}

const IDLE = { status: 'idle', text: '', rows: [], notes: [], title: '' }
// What goes to the textbooks is a lesson name, and nothing else is sent. A 课标 code such as MA-S3-NA-01 is none. Neither
// is a pasted paragraph, or anything with a long number in it (a phone or ID number): no lesson is called that.
const isLessonName = text => text.length >= 2 && text.length <= 60 && !/^[a-z]{2}-[a-z0-9]/iu.test(text) && !/\d{7,}/u.test(text)
const keyOf = row => (row.kind === 'lesson' ? `lesson:${row.href}` : row.kind === 'standard' ? `standard:${row.i}` : row.kind)
const sitePath = url => String(url || '').replace(/^https?:\/\/[^/]+/u, '')

// a title without its number and punctuation: 「第1课 古代埃及」 and 「古代埃及」 are one lesson
const bare = title => String(title || '').replace(/^(?:第[一二三四五六七八九十百\d]+\s*(?:单元|章|节|课)|[\d.]+)\s*/u, '').replace(/[\s"'“”‘’《》〈〉「」（）()，,。.、：:；;！!？?·\-—_]/gu, '').toLowerCase()

// The words, looked up in every textbook's 目录 by the tool AI clients use (find_textbook_chapter). Asked once per
// submit, never per keystroke, and in the request body: an address is kept by request logs and the CDN cache.
// A chapter is listed after the lessons unless it is one of them again, and each place is listed once: a row is told
// from the others by where it leads.
async function findLessons(text, signal) {
    const response = await fetch('/api/v1/plugin/textbook-chapter', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ query: text }), signal })
    const body = await response.json().catch(() => null)
    // 400 is the tool saying the words hold no lesson title: an answer, not a failure
    if (response.status === 400 && body?.error) return { rows: [], notes: [body.error], title: '' }
    if (!response.ok || !body) throw new Error(`lesson lookup failed (${response.status})`)
    const lessons = (body.lessons || []).map(item => ({ title: item.lesson, book: item.textbook, meta: [item.textbook, item.unit !== item.lesson ? item.unit : ''].filter(Boolean).join(' · '), href: sitePath(item.url) }))
    const chapters = (body.results || []).map(item => ({ title: item.chapter, book: item.textbook, meta: item.textbook, href: sitePath(item.url) }))
        .filter(chapter => !lessons.some(lesson => lesson.book === chapter.book && bare(lesson.title) === bare(chapter.title)))
    const rows = [...lessons, ...chapters].filter((row, k, all) => row.title && row.href.startsWith('/') && all.findIndex(other => other.href === row.href) === k)
    const none = body.elsewhere?.length ? `教材里没有找到这一课。同名的课在：${body.elsewhere.join('、')}，请核对年级、册次或版本。` : '教材里没有找到叫这个名字的课。'
    const notes = [rows.length ? body.mismatch : '', rows.length && body.other_editions?.length ? `其他版本也有这一课：${body.other_editions.join('、')}` : '', rows.length ? '' : none].filter(Boolean)
    return { rows, notes, title: body.understood?.title || '' }
}

/**
 * ⌘K, the site's one search box. Codes, standard names and 要点 text match as you type (matches light up in the sky
 * behind). A lesson name is looked up in the textbooks on Enter: the first row asks, and its answer, 「教材里的课」,
 * takes its place above the 课标. The last row hands the words to AI search.
 */
export default function CommandPalette({ open, onClose, initialQuery = '', findOnOpen = false }) {
    const { data: K, ensureData, engineRef } = useSky()
    const navigate = useNavigate()
    const [q, setQ] = useState(initialQuery)
    // the highlighted row, by what it is: rows arriving above it (the lessons, the 课标 once loaded) do not move it
    const [selKey, setSelKey] = useState(null)
    // the lesson lookup for the words in found.text: idle, loading, done or failed
    const [found, setFound] = useState(IDLE)
    const lookupRef = useRef(null)
    const dataRef = useRef(K)
    dataRef.current = K
    const inputRef = useRef(null)

    const lookFor = useCallback((words, where) => {
        lookupRef.current?.abort()
        const controller = new AbortController()
        lookupRef.current = controller
        const timer = setTimeout(() => controller.abort(), 8000)
        setFound({ ...IDLE, status: 'loading', text: words })
        findLessons(words, controller.signal)
            .then(answer => ({ ...answer, status: 'done', text: words }), () => ({ ...IDLE, status: 'failed', text: words }))
            .then(next => {
                clearTimeout(timer)
                // closed, or asked again since
                if (lookupRef.current !== controller) return
                setFound(next)
                const standards = (dataRef.current ? searchStarmap(dataRef.current, words) : null)?.length || 0
                const kind = next.status === 'failed' ? 'lookup_failed' : next.rows.length ? (standards ? 'both' : 'lesson') : standards ? 'standard' : 'none'
                trackUmamiEvent('site_search', { where, kind, count_bucket: countBucket(next.rows.length + standards) })
            })
    }, [])

    useEffect(() => {
        if (!open) return undefined
        setQ(initialQuery)
        setSelKey(null)
        setFound(IDLE)
        ensureData().catch(() => {})
        // the home page's box was submitted: its words go to the textbooks at once
        const words = initialQuery.trim()
        if (findOnOpen && isLessonName(words)) lookFor(words, 'home')
        const back = document.activeElement
        requestAnimationFrame(() => inputRef.current?.focus())
        return () => {
            const pending = lookupRef.current
            lookupRef.current = null
            pending?.abort()
            engineRef.current?.setPaletteHighlight(null)
            if (back && back.focus) back.focus({ preventScroll: true })
        }
    }, [open, initialQuery, findOnOpen, ensureData, engineRef, lookFor])

    const text = q.trim()
    const results = useMemo(() => (K ? searchStarmap(K, q) : null), [K, q])
    const shown = useMemo(() => (results || []).slice(0, 60), [results])
    const lookup = found.text === text ? found : IDLE
    const canFind = isLessonName(text)
    // every row Enter can act on, in the order drawn: the lessons (or the row that asks for them), the 课标, the hand-off to AI
    const rows = useMemo(() => [
        ...(lookup.status === 'done' ? lookup.rows.map(row => ({ kind: 'lesson', ...row })) : canFind ? [{ kind: 'find' }] : []),
        ...shown.map(i => ({ kind: 'standard', i })),
        ...(text.length >= 2 ? [{ kind: 'ai' }] : [])
    ], [lookup, canFind, shown, text])
    // the row that asked for the lessons is gone once they arrive: the first of them takes the highlight
    const sel = Math.max(0, rows.findIndex(row => keyOf(row) === selKey))

    useEffect(() => {
        if (open) engineRef.current?.setPaletteHighlight(results)
    }, [open, results, engineRef])

    const choose = useCallback(k => {
        const row = rows[k]
        if (!row) return
        if (row.kind === 'find') {
            if (lookup.status !== 'loading') lookFor(text, 'palette')
            return
        }
        if (row.kind === 'standard' && !K) return
        trackUmamiEvent('site_search_pick', { kind: row.kind })
        onClose()
        if (row.kind === 'lesson') navigate(row.href)
        else if (row.kind === 'ai') navigate(`/smart-search?q=${encodeURIComponent(text)}`, { state: { run: true } })
        else navigate(starHref(K.S[row.i][F.CODE]))
    }, [rows, lookup, text, K, lookFor, onClose, navigate])

    useEffect(() => {
        document.getElementById(`kb-opt-${sel}`)?.scrollIntoView?.({ block: 'nearest' })
    }, [sel])

    if (!open) return null
    const onKeyDown = event => {
        // Enter that confirms a word in a Chinese input method is not a search
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (rows.length) setSelKey(keyOf(rows[(sel + (event.key === 'ArrowDown' ? 1 : rows.length - 1)) % rows.length]))
        }
        else if (event.key === 'Enter') { event.preventDefault(); choose(sel) }
        else if (event.key === 'Escape') { event.preventDefault(); onClose() }
        // the dialog is modal: Tab stays on the search box, so Esc and the arrows keep working
        else if (event.key === 'Tab') { event.preventDefault(); inputRef.current?.focus() }
    }
    const lessonCount = lookup.status === 'done' ? `${lookup.rows.length} 课 · ` : ''
    // read out by screen readers: the rows change under the search box without moving focus
    const said = lookup.status === 'loading' ? '正在教材里找这一课' : lookup.status === 'failed' ? '没查到课，可以重试' : lookup.status === 'done' ? `教材里找到 ${lookup.rows.length} 课。${lookup.notes.join('')}` : ''
    const option = k => ({ id: `kb-opt-${k}`, role: 'option', 'aria-selected': k === sel, onClick: () => choose(k), onPointerMove: () => setSelKey(keyOf(rows[k])) })

    return (
        <div className={styles.scrim} onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
            <div className={styles.palette} role="dialog" aria-modal="true" aria-label="搜课名或课标" data-solid onKeyDown={onKeyDown}>
                <div className={styles.input}>
                    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></svg>
                    <label className="sr-only" htmlFor="kb-palette-q">搜课名或课标</label>
                    <input
                        ref={inputRef}
                        id="kb-palette-q"
                        type="search"
                        autoComplete="off"
                        placeholder="课题、课标编码或关键词"
                        role="combobox"
                        aria-expanded="true"
                        aria-controls="kb-palette-list"
                        aria-activedescendant={rows.length ? `kb-opt-${sel}` : undefined}
                        value={q}
                        onChange={event => { setQ(event.target.value); setSelKey(null) }}
                    />
                    <span className={styles.count}>{!K ? '载入中' : results == null ? `${K.N.toLocaleString('en-US')} 条` : `${lessonCount}课标 ${results.length} 条`}</span>
                </div>
                {/* hints sit outside the listbox, which holds options only */}
                {results == null ? <p className={styles.empty}>输入课题、课标编码或关键词</p> : null}
                {results && !results.length && lookup.status !== 'done' ? <p className={styles.empty}>课标里没有字面匹配</p> : null}
                <p className="sr-only" role="status">{said}</p>
                <ul className={styles.results} id="kb-palette-list" role="listbox" aria-label="搜索结果">
                    {canFind ? <li role="presentation" className={styles.group}>教材里的课</li> : null}
                    {lookup.notes.map(note => <li key={note} role="presentation" className={styles.note}>{note}</li>)}
                    {rows.map((row, k) => {
                        if (row.kind === 'find') {
                            return (
                                <li key="find" {...option(k)} className={`${styles.option} ${styles.lesson}`}>
                                    <i aria-hidden="true" />
                                    <span className={styles.title}>{lookup.status === 'loading' ? '正在教材里找这一课…' : lookup.status === 'failed' ? '没查到课，重试' : `在教材里找这一课：${text}`}</span>
                                    <span className={styles.meta}>{lookup.status === 'failed' ? '教材目录这次没有连上 · 回车再查一次' : '按课题查各版本教材的目录 · 回车'}</span>
                                </li>
                            )
                        }
                        if (row.kind === 'lesson') {
                            return (
                                <li key={row.href} {...option(k)} className={`${styles.option} ${styles.lesson}`}>
                                    <i aria-hidden="true" />
                                    <span className={styles.title}><Mark text={row.title} query={lookup.title || q} /></span>
                                    <span className={styles.meta}>{row.meta}</span>
                                </li>
                            )
                        }
                        if (row.kind === 'ai') {
                            return (
                                <li key="ai" {...option(k)} className={`${styles.option} ${styles.ai}`}>
                                    <i aria-hidden="true" />
                                    <span className={styles.title}>用一句话找：{text}</span>
                                    <span className={styles.meta}>kebiao 读懂这句话，再逐条核对要点原文 · 约 10–20 秒</span>
                                </li>
                            )
                        }
                        if (!K) return null
                        const s = K.S[row.i]
                        return (
                            <Fragment key={s[F.CODE]}>
                                {canFind && rows[k - 1]?.kind !== 'standard' ? <li role="presentation" className={styles.group}>课标</li> : null}
                                <li {...option(k)} className={styles.option} style={{ '--c': K.subjects[s[F.SUBJ]].color }}>
                                    <i aria-hidden="true" />
                                    <span className={styles.title}><Mark text={s[F.TITLE]} query={q} /></span>
                                    <span className={styles.meta}>{s[F.CODE]} · {K.subjects[s[F.SUBJ]].name} · {stageRange(K, s[F.SUBJ], s[F.BAND])} · {K.cons[s[F.CON]][C.NAME]}</span>
                                </li>
                            </Fragment>
                        )
                    })}
                </ul>
            </div>
        </div>
    )
}
