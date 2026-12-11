// Older browsers (iOS < 15.4, old WeChat/Android WebViews) lack .at(); without it pages crash.
function toInteger(value) {
    const number = Number(value)
    if (Number.isNaN(number)) return 0
    return Math.trunc(number)
}

function at(index) {
    if (this == null) throw new TypeError('Cannot convert undefined or null to object')
    const length = this.length >>> 0
    const relative = toInteger(index)
    const k = relative >= 0 ? relative : length + relative
    if (k < 0 || k >= length) return undefined
    return typeof this === 'string' || this instanceof String ? String(this).charAt(k) : this[k]
}

const typedArray = Object.getPrototypeOf(Int8Array.prototype)
;[Array.prototype, String.prototype, typedArray].forEach(proto => {
    if (proto && typeof proto.at !== 'function') {
        Object.defineProperty(proto, 'at', { value: at, writable: true, configurable: true, enumerable: false })
    }
})
