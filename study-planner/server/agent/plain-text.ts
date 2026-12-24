/** The chat shows plain text, but the model sometimes writes markdown bold and LaTeX. This makes both readable. */

const SYMBOLS: Record<string, string> = {
  rightarrow: '→', to: '→', longrightarrow: '→', leftarrow: '←', rightleftharpoons: '⇌', cdot: '·', times: '×', div: '÷', pm: '±',
  approx: '≈', neq: '≠', leq: '≤', le: '≤', geq: '≥', ge: '≥', infty: '∞', degree: '°', circ: '°',
  Delta: 'Δ', alpha: 'α', beta: 'β', gamma: 'γ', theta: 'θ', lambda: 'λ', mu: 'μ', pi: 'π', rho: 'ρ', omega: 'ω', Omega: 'Ω'
}
const SUPER: Record<string, string> = { '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶', '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻' }
const SUB: Record<string, string> = { '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆', '7': '₇', '8': '₈', '9': '₉', '+': '₊', '-': '₋' }

const small = (map: Record<string, string>, mark: string) => (_: string, group: string | undefined, one: string | undefined) => {
  const s = group ?? one ?? ''
  return [...s].every((c) => map[c]) ? [...s].map((c) => map[c]).join('') : `${mark}${s.length > 1 ? `(${s})` : s}`
}

function formula(latex: string): string {
  return latex
    .replace(/\\(?:text|mathrm|mathbf)\{([^{}]*)\}/g, '$1')
    .replace(/\\sqrt\{([^{}]*)\}/g, '√($1)')
    .replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, (_, a: string, b: string) => [a, b].map((x) => (/^[\p{L}\d]+$/u.test(x) ? x : `(${x})`)).join('/'))
    .replace(/\\([A-Za-z]+)/g, (_, name: string) => SYMBOLS[name] ?? '')
    .replace(/\^(?:\{([^{}]*)\}|(\S))/g, small(SUPER, '^'))
    .replace(/_(?:\{([^{}]*)\}|(\S))/g, small(SUB, '_'))
    .replace(/\\[,;! ]?|[{}]/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
}

export function plainText(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/\$\$?([^$\n]+)\$\$?/g, (all, inner: string) => (/[\\^_=]/.test(inner) ? formula(inner) : all))
}
