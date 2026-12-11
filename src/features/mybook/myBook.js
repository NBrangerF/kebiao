import { useMemo, useSyncExternalStore } from 'react'

// 「我的书」: the textbook a teacher last opened or prepared from, kept on this device only.
// It uses the key AI 备课 has written since 10-30 ({ subject, edition }) and adds what the header needs
// to name the book, plus the last lesson prepared from it.
const KEY = 'kebiao.lessonPlan.lastBook'
const EVENT = 'kebiao:mybook'
// the last few books, most recent first (same device-only storage as 我的书)
const RECENT_KEY = 'kebiao.lessonPlan.recentBooks'
const RECENT_MAX = 3

// The star-map's subject colours (public/data/starmap.json), for the book's spine.
export const SPINE_COLORS = {
    morality_law: '#EC6FA0', chinese: '#F2603A', math: '#3FA2E0', english: '#7D8AF8', history: '#D98C55',
    geography: '#93CF5A', science: '#45C46F', physics: '#EF5A63', chemistry: '#DC6CD2', biology: '#5DBFA1',
    it: '#4FD1C5', pe: '#F4B32F', arts: '#C08CF0', art: '#C08CF0', music: '#C08CF0', labor: '#B6C94A'
}

function readRaw() {
    try { return window.localStorage.getItem(KEY) || '' } catch { return '' }
}

function readRecentRaw() {
    try { return window.localStorage.getItem(RECENT_KEY) || '' } catch { return '' }
}

function parseRecent(raw) {
    try {
        const list = JSON.parse(raw || '[]')
        return Array.isArray(list) ? list.filter(book => book && typeof book === 'object' && book.edition && book.subject && book.title) : []
    } catch { return [] }
}

// put a book at the front of the recent list; a book without a title can't be named, so it is skipped
function pushRecent(book) {
    if (!book?.edition || !book?.subject || !book?.title) return
    const { lesson, ...fields } = book
    const list = [fields, ...parseRecent(readRecentRaw()).filter(item => item.edition !== fields.edition)].slice(0, RECENT_MAX)
    try { window.localStorage.setItem(RECENT_KEY, JSON.stringify(list)) } catch { /* storage full or blocked: recents are optional */ }
}

export function readMyBook() {
    try { return JSON.parse(readRaw() || 'null') } catch { return null }
}

/** The fields worth keeping from a catalogue or platform book record. */
export function bookFields(book) {
    if (!book) return {}
    const { edition_id: edition, subject, title, edition_name, grade, volume, subject_slug } = book
    return { edition, subject, title, edition_name, grade, volume, subject_slug }
}

/** Remember a book; fields for the same book are merged, a different book replaces the old one. `lesson: null` forgets the lesson. */
export function saveMyBook(patch) {
    if (!patch?.edition || !patch?.subject) return
    const prev = readMyBook()
    const defined = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined && value !== null && value !== ''))
    const next = prev?.edition === patch.edition ? { ...prev, ...defined } : defined
    if (patch.lesson === null) delete next.lesson
    const raw = JSON.stringify(next)
    if (raw === readRaw()) return
    try { window.localStorage.setItem(KEY, raw) } catch { return }
    // the book she is leaving (kept from before recents existed) and the one she is on
    if (prev?.edition !== next.edition) pushRecent(prev)
    pushRecent(next)
    window.dispatchEvent(new Event(EVENT))
}

/** 「人教版 PEP（三年级起点）」→ 人教, 「外研社版（孙有中）」→ 外研社: the publisher, short enough for the header. */
export const publisherOf = name => String(name || '').replace(/（.*?）|\(.*?\)/gu, '').replace(/\s*PEP\b/u, '').replace(/版$/u, '').trim()

/** A revised printing that is not in classrooms yet (2024 修订 印前样本). */
export const isPrepress = name => String(name || '').includes('印前样本')

/** Opening a book's page remembers it, except another publisher's book of the teacher's own subject: a 北师大版
 *  teacher who follows a link into a 人教版 book keeps her book (换一本 and 设为我的书 change it on purpose). */
export function viewMyBook(patch) {
    const prev = readMyBook()
    // looking at next term's 印前样本 doesn't move a teacher off the book they teach from
    if (prev?.subject && prev.subject === patch?.subject && isPrepress(patch?.edition_name)) return
    if (prev?.subject && prev.subject === patch?.subject && prev.edition_name && patch?.edition_name && publisherOf(prev.edition_name) !== publisherOf(patch.edition_name)) return
    saveMyBook(patch)
}

function subscribe(onChange) {
    window.addEventListener(EVENT, onChange)
    window.addEventListener('storage', onChange)
    return () => {
        window.removeEventListener(EVENT, onChange)
        window.removeEventListener('storage', onChange)
    }
}

/** "数学 7上", "人教", the book's page and its spine colour; null until a book with a title is remembered. */
export function describeBook(book) {
    if (!book?.edition || !book?.subject || !book?.title) return null
    const grade = book.grade ? `${book.grade}${String(book.volume || '').slice(0, 1)}` : ''
    return {
        ...book,
        short: [book.subject, grade].filter(Boolean).join(' '),
        publisher: publisherOf(book.edition_name),
        href: book.edition.startsWith('pf_') ? `/textbooks/${book.edition}/standards` : `/textbooks/${book.edition}`,
        color: SPINE_COLORS[book.subject_slug] || 'var(--kb-gold)'
    }
}

/** The books she opened last (at most 3, newest first, the current one included), described like 我的书. */
export function recentBooks() {
    return parseRecent(readRecentRaw()).map(describeBook).filter(Boolean)
}

export function useRecentBooks() {
    const raw = useSyncExternalStore(subscribe, readRecentRaw, () => '')
    return useMemo(() => parseRecent(raw).map(describeBook).filter(Boolean), [raw])
}

export function useMyBook() {
    const raw = useSyncExternalStore(subscribe, readRaw, () => '')
    return useMemo(() => {
        try { return describeBook(JSON.parse(raw || 'null')) } catch { return null }
    }, [raw])
}
