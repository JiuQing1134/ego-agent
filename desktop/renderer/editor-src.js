import { EditorView, basicSetup } from 'codemirror';
import { EditorState, Compartment } from '@codemirror/state';
import { javascript } from '@codemirror/lang-javascript';
import { json } from '@codemirror/lang-json';
import { markdown } from '@codemirror/lang-markdown';
import { rust } from '@codemirror/lang-rust';
import { oneDark } from '@codemirror/theme-one-dark';

const langCompartment = new Compartment();
let view = null;
let changeCb = null;

function langFor(filename) {
  const ext = String(filename || '').toLowerCase().split('.').pop();
  if (['js', 'mjs', 'cjs', 'jsx'].includes(ext)) return javascript();
  if (['ts', 'tsx'].includes(ext)) return javascript({ typescript: true });
  if (ext === 'json') return json();
  if (['md', 'markdown'].includes(ext)) return markdown();
  if (ext === 'rs') return rust();
  return [];
}

const vscodeTheme = EditorView.theme(
  {
    '&': { backgroundColor: '#1e1e1e', color: '#d4d4d4', height: '100%', fontSize: '13px' },
    '.cm-content': {
      caretColor: '#aeafad',
      fontFamily: "Consolas, 'Cascadia Code', 'Courier New', monospace",
      padding: '8px 0',
    },
    '.cm-gutters': { backgroundColor: '#1e1e1e', color: '#858585', border: 'none' },
    '.cm-activeLine': { backgroundColor: '#2a2d2e' },
    '.cm-activeLineGutter': { backgroundColor: '#2a2d2e', color: '#c6c6c6' },
    '&.cm-focused': { outline: 'none' },
    '.cm-selectionBackground, ::selection': { backgroundColor: '#264f78 !important' },
    '.cm-scroller': { overflow: 'auto', fontFamily: "Consolas, 'Cascadia Code', 'Courier New', monospace" },
    '.cm-foldGutter': { width: '10px' },
  },
  { dark: true },
);

export function init({ parent, onChange }) {
  changeCb = onChange || null;
  view = new EditorView({
    state: EditorState.create({
      doc: '',
      extensions: [
        basicSetup,
        oneDark,
        vscodeTheme,
        langCompartment.of([]),
        EditorView.updateListener.of((u) => {
          if (u.docChanged && changeCb) changeCb();
        }),
      ],
    }),
    parent,
  });
  return view;
}

export function setDoc(text, filename) {
  if (!view) return;
  view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text || '' },
    effects: langCompartment.reconfigure(langFor(filename)),
  });
}

export function getDoc() {
  return view ? view.state.doc.toString() : '';
}

export function focus() {
  if (view) view.focus();
}

export function gotoLine(lineNo) {
  if (!view) return;
  const doc = view.state.doc;
  const n = Math.max(1, Math.min(Number(lineNo) || 1, doc.lines));
  const info = doc.line(n);
  view.dispatch({
    selection: { anchor: info.from },
    effects: EditorView.scrollIntoView(info.from, { y: 'center' }),
  });
  view.focus();
}
