/** How a study note is laid out. One text for the Tidy up and Write buttons, Levi's own drafts and the revision summary. */

/** Which Mermaid diagram fits what; the model picks, flowchart is the safe default. */
export const DIAGRAM_TYPES = `Pick the type that fits:
- process, cycle, cause and effect, or unsure: "graph TD" or "graph LR" with nodes like A["Step 1"]
- events over time (history, phases): "timeline" (title, then "1914 : Start of war")
- a topic with sub-topics (overview, categories): "mindmap" (root((Topic)) then indented branches)
- parts of a whole or shares: "pie title Name" with lines like "Part" : 40
- back-and-forth between actors: "sequenceDiagram"
Use only these types, and plain text labels without special characters.`

export const NOTE_STYLE = [
  'Like a good student\'s own notes: short and concrete, no introduction, no conclusion, no filler ("In this note…", "It is important to…").',
  'A short <h3> heading per part, bullet lists (<ul><li>) for facts, <b> for key terms, <mark class="hl-yellow"> only for the one or two facts to remember most.',
  'A formula goes in its own "formula" block (KaTeX LaTeX), never inside the text.',
  `Add a "diagram" block (Mermaid, 3-7 short items) only where it is easier to see than to read. ${DIAGRAM_TYPES}`
] as const

export const BLOCK_FIELDS = {
  html: 'text: HTML using only <h3>, <p>, <ul>, <ol>, <li>, <b>, <i>, <u>, <br> and <mark class="hl-yellow">',
  latex: 'formula: KaTeX LaTeX without $ signs',
  mermaid: 'diagram: Mermaid code (flowchart, timeline, mindmap, pie or sequenceDiagram) without ``` fences',
  label: 'formula / diagram: short name (2-5 words)'
} as const
