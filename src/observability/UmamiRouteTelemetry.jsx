import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'
import { trackUmamiEvent } from './umamiTelemetry.js'

function safeDecode(value) {
    try {
        return decodeURIComponent(value)
    } catch {
        return value
    }
}

// The pages that show a textbook lesson with its 课标. Page loads can't count them, since crawlers load these pages by
// the thousand: a visit counts once a person presses, taps or types there.
const LESSON_PAGES = [[/^\/textbooks\/[^/]+\/standards$/u, 'alignment'], [/^\/textbook-units\/[^/]+$/u, 'unit'], [/^\/lesson-plan$/u, 'lesson_plan']]
const INPUTS = ['pointerdown', 'keydown', 'touchstart']

export default function UmamiRouteTelemetry() {
    const { pathname, search } = useLocation()
    const previousPathRef = useRef('')
    const learningMapOpenRef = useRef(false)

    useEffect(() => {
        if (previousPathRef.current !== pathname) {
            previousPathRef.current = pathname
            const subjectMatch = pathname.match(/^\/subjects\/([^/]+)$/u)
            const standardMatch = pathname.match(/^\/standards\/([^/]+)$/u)

            if (subjectMatch) {
                trackUmamiEvent('subject_open', { subject_slug: safeDecode(subjectMatch[1]) })
            } else if (standardMatch) {
                trackUmamiEvent('standard_open', { standard_code: safeDecode(standardMatch[1]) })
            } else if (pathname === '/smart-search') {
                trackUmamiEvent('smart_search_open')
            } else if (pathname === '/open-data') {
                trackUmamiEvent('api_docs_open')
            }
        }

        const standardMatch = pathname.match(/^\/standards\/([^/]+)$/u)
        const learningMapOpen = Boolean(standardMatch) && new URLSearchParams(search).get('view') === 'learning-map'
        if (learningMapOpen && !learningMapOpenRef.current) {
            trackUmamiEvent('learning_map_open', { standard_code: safeDecode(standardMatch[1]) })
        }
        learningMapOpenRef.current = learningMapOpen
    }, [pathname, search])

    useEffect(() => {
        const where = LESSON_PAGES.find(([pattern]) => pattern.test(pathname))?.[1]
        if (!where) return undefined
        const off = () => INPUTS.forEach(name => window.removeEventListener(name, used, true))
        function used(event) {
            if (!event.isTrusted) return
            // the Umami script can load after the first press: keep listening until the event has gone out
            if (trackUmamiEvent('lesson_page_used', { where })) off()
        }
        INPUTS.forEach(name => window.addEventListener(name, used, { passive: true, capture: true }))
        return off
    }, [pathname])

    return null
}
