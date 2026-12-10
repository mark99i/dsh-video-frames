/**
 * Browser-half tests for `dsh-video-frames`.
 *
 * The module is loaded the way the Web shell loads a plugin bundle: a fake
 * `window.__ModuleLoader__` captures the `{ id, factory }` definition, the
 * factory runs against a mini React, and `apply` runs against a fake Client
 * context. The renderer below walks the produced `{ type, props }` tree and
 * keeps hook state per component instance across passes, so an effect queued in
 * the first pass can settle and be observed in the second — that is how the
 * gallery's placeholder → loaded transition is covered without a browser.
 *
 * Deliberate limits: no DOM, no layout, no CSS, no real React reconciler. The
 * tests prove data flow, labels, registration, and defensive fallbacks; they do
 * not prove how the card looks.
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'

// --------------------------------------------------------------- fake React --

/** Hook host of the component currently rendering, set by the renderer. */
let hookHost = null

/** Minimal React surface: element factory plus hook stubs backed by a host record. */
const React = {
  createElement(type, props, ...children) {
    return { type, props: props ?? {}, children }
  },
  useState(initial) {
    const host = hookHost
    const slot = host.cursor++
    if (!(slot in host.states)) host.states[slot] = typeof initial === 'function' ? initial() : initial
    return [host.states[slot], (update) => {
      host.states[slot] = typeof update === 'function' ? update(host.states[slot]) : update
      host.dirty = true
    }]
  },
  useEffect(effect, deps) {
    const host = hookHost
    const slot = host.cursor++
    host.effects.push({ slot, effect, deps })
  },
  useMemo(factory) {
    const host = hookHost
    const slot = host.cursor++
    if (!(slot in host.memo)) host.memo[slot] = factory()
    return host.memo[slot]
  },
  useCallback(callback) {
    hookHost.cursor++
    return callback
  },
  useRef(value) {
    const host = hookHost
    const slot = host.cursor++
    if (!(slot in host.refs)) host.refs[slot] = { current: value }
    return host.refs[slot]
  },
  Fragment: 'vf-test-fragment',
  memo(component) {
    return component
  },
}

/**
 * Build a two-pass renderer over one component.
 * @param {Function} component - the Tool view component to mount.
 * @returns {{ render: (props: object) => object }} a renderer whose hook state survives passes.
 */
function createRenderer(component) {
  const instances = new Map()

  /**
   * Render one node, resolving functional components depth-first.
   * @param {unknown} element - a rendered element or child value.
   * @param {string} path - stable identity of this position in the tree.
   * @returns {unknown} host elements only (components inlined, text kept).
   */
  function renderElement(element, path) {
    if (element === null || element === undefined || typeof element === 'boolean') return null
    if (typeof element === 'string' || typeof element === 'number') return element
    if (Array.isArray(element)) {
      return element
        .map((child, index) => renderElement(child, `${path}.${index}`))
        .filter(child => child !== null)
    }
    if (typeof element !== 'object') return null
    const { type, props } = element
    const children = element.children ?? []
    if (type === React.Fragment) {
      return children
        .map((child, index) => renderElement(child, `${path}.${index}`))
        .filter(child => child !== null)
    }
    if (typeof type === 'function') {
      const name = type.name === '' ? 'anonymous' : type.name
      const identity = `${path}::${name}`
      let instance = instances.get(identity)
      if (instance === undefined) {
        instance = { states: [], ran: {}, memo: {}, refs: {}, effectState: {}, cursor: 0, effects: [], dirty: false }
        instances.set(identity, instance)
      }
      const previous = hookHost
      hookHost = instance
      instance.cursor = 0
      instance.effects = []
      let tree
      try {
        tree = type(props)
      } finally {
        hookHost = previous
      }
      for (const entry of instance.effects) {
        const key = entry.deps === undefined ? undefined : JSON.stringify(entry.deps)
        const previous = instance.effectState[entry.slot]
        if (previous !== undefined && previous.key === key) continue
        if (previous !== undefined && typeof previous.cleanup === 'function') previous.cleanup()
        const cleanup = entry.effect()
        instance.effectState[entry.slot] = { key, cleanup: typeof cleanup === 'function' ? cleanup : undefined }
      }
      return renderElement(tree, identity)
    }
    return {
      type,
      props,
      children: children
        .map((child, index) => renderElement(child, `${path}.${index}`))
        .filter(child => child !== null),
    }
  }

  return {
    /**
     * Render the component once.
     * @param {object} props - Tool view props.
     * @returns {object} the host-element tree.
     */
    render(props) {
      return renderElement({ type: component, props, children: [] }, 'root')
    },
  }
}

// ------------------------------------------------------------- tree helpers --

/**
 * Visit every host element of a rendered tree.
 * @param {unknown} node - rendered node.
 * @param {(element: object) => void} visit - visitor.
 */
function walk(node, visit) {
  if (node === null || node === undefined) return
  if (Array.isArray(node)) {
    for (const child of node) walk(child, visit)
    return
  }
  if (typeof node !== 'object') return
  if (typeof node.type === 'string') visit(node)
  for (const child of node.children ?? []) walk(child, visit)
}

/**
 * Collect host elements matching a predicate.
 * @param {unknown} node - rendered tree.
 * @param {(element: object) => boolean} predicate - match test.
 * @returns {object[]} matches in tree order.
 */
function collect(node, predicate) {
  const found = []
  walk(node, (element) => {
    if (predicate(element)) found.push(element)
  })
  return found
}

/**
 * Find the first host element matching a predicate.
 * @param {unknown} node - rendered tree.
 * @param {(element: object) => boolean} predicate - match test.
 * @returns {object | undefined} the first match.
 */
function find(node, predicate) {
  return collect(node, predicate)[0]
}

/**
 * Predicate matching one CSS class.
 * @param {string} name - class name.
 * @returns {(element: object) => boolean} the predicate.
 */
function byClass(name) {
  return element => typeof element.props?.className === 'string'
    && element.props.className.split(/\s+/u).includes(name)
}

/**
 * Flatten the reader-visible text of a rendered tree.
 * `<style>` content is skipped: CSS rules are not UI copy.
 * @param {unknown} node - rendered node.
 * @returns {string} the joined text.
 */
function visibleText(node) {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(visibleText).join(' ')
  if (typeof node === 'object' && node.type === 'style') return ''
  return (node.children ?? []).map(visibleText).join(' ')
}

// ------------------------------------------------------------ module loading --

/** Cached module load: the fake loader and factory run once for the whole file. */
let cachedPlugin

/**
 * Load `client.js` through a fake module loader.
 * @returns {Promise<{ definition: object, plugin: object, openCalls: unknown[][] }>} the captured definition and plugin object.
 */
async function loadPlugin() {
  if (cachedPlugin !== undefined) return cachedPlugin
  let definition
  const openCalls = []
  const documentListeners = new Map()
  globalThis.window = {
    __ModuleLoader__: {
      load(value) {
        definition = value
      },
    },
    open(...args) {
      openCalls.push(args)
      return null
    },
  }
  globalThis.document = {
    activeElement: null,
    body: { style: {} },
    addEventListener(type, listener) {
      documentListeners.set(type, listener)
    },
    removeEventListener(type) {
      documentListeners.delete(type)
    },
  }
  /** Portal stub: renders the overlay in place so the tree walker can see it. */
  const ReactDOM = {
    createPortal(node) {
      return { type: 'vf-portal', props: {}, children: [node] }
    },
  }
  await import('../client.js')
  assert.ok(definition, 'the browser module registered itself with the module loader')
  assert.equal(definition.id, 'dsh-video-frames', 'the module id equals the package name')
  const plugin = definition.factory((specifier) => {
    if (specifier === 'react') return React
    if (specifier === 'react-dom') return ReactDOM
    throw new Error(`unexpected browser module request: ${specifier}`)
  })
  cachedPlugin = { definition, plugin, openCalls, documentListeners }
  return cachedPlugin
}

// ------------------------------------------------------------- fake context --

/**
 * Interpolate one dictionary template the way `ctx.locale.bind` does.
 * @param {Record<string, string>} dictionary - one language dictionary.
 * @param {string} key - locale key.
 * @param {Record<string, unknown>} [params] - interpolation values.
 * @returns {string} the localized text.
 */
function translate(dictionary, key, params) {
  const template = dictionary[key] ?? key
  if (params === undefined) return template
  return template.replace(/\{(\w+)\}/gu, (match, name) => (name in params ? String(params[name]) : match))
}

/**
 * Build a localizer over one captured dictionary.
 * @param {Record<string, Record<string, string>>} dictionaries - namespace dictionaries.
 * @returns {(key: string, params?: Record<string, unknown>) => string} the localizer.
 */
function makeT(dictionaries) {
  const english = dictionaries.en ?? {}
  return (key, params) => translate(english, key, params)
}

/**
 * Run the plugin's `apply` against fake Client services.
 * @param {object} plugin - plugin object returned by the factory.
 * @returns {object} captured effects, dictionaries, registrations, and injections.
 */
function mount(plugin) {
  const effects = []
  const dictionaries = new Map()
  const registrations = []
  const injections = []
  const ctx = {
    effect(run, label) {
      const disposer = typeof run === 'function' ? run() : undefined
      effects.push({ label, disposer })
      return () => {}
    },
    locale: {
      register(namespace, dicts) {
        dictionaries.set(namespace, dicts)
        return () => {}
      },
      bind: namespace => (key, params) => translate(dictionaries.get(namespace)?.en ?? {}, key, params),
    },
    slots: {
      inject(name, callback) {
        injections.push({ name, effect: callback() })
      },
      register(options, component) {
        const registration = { options, component }
        registrations.push(registration)
        return registration
      },
    },
  }
  plugin.apply(ctx)
  return { effects, dictionaries, registrations, injections }
}

/**
 * Mount the plugin and return the registered card component with the English localizer.
 * @returns {Promise<{ component: Function, t: Function, registrations: object[], dictionaries: Map<string, object>, openCalls: unknown[][] }>} the mounted card.
 */
async function mountCard() {
  const { plugin, openCalls, documentListeners } = await loadPlugin()
  const mounted = mount(plugin)
  const card = mounted.registrations.find(entry => entry.options.name === 'tool.call.toolview')
  assert.ok(card, 'the tool.call.toolview registration exists')
  return {
    component: card.component,
    t: makeT(mounted.dictionaries.get('video-frames')),
    registrations: mounted.registrations,
    dictionaries: mounted.dictionaries,
    openCalls,
    documentListeners,
  }
}

// ------------------------------------------------------------- fixture data --

/**
 * Build a `PartialArguments`-shaped argument view over one value record.
 * @param {Record<string, unknown>} [values] - argument values.
 * @returns {object} the lazy argument view.
 */
function fakeArgs(values = {}) {
  return {
    has: key => Object.hasOwn(values, key),
    complete: key => Object.hasOwn(values, key),
    text(key) {
      const value = values[key]
      return typeof value === 'string' ? value : undefined
    },
    value: key => values[key],
    stringLength(key) {
      const value = values[key]
      return typeof value === 'string' ? value.length : undefined
    },
    keys: () => Object.keys(values),
  }
}

/**
 * Build one durable image content block.
 * @param {string} id - attachment id.
 * @param {number} [width] - pixel width.
 * @param {number} [height] - pixel height.
 * @returns {object} the content block.
 */
function imageBlock(id, width = 512, height = 640) {
  return {
    type: 'image',
    attachment: { attachmentId: id, mediaType: 'image/jpeg', bytes: 4096, width, height, name: `${id}.jpg` },
  }
}

/** Model-facing envelope a frames result carries, including the coverage sentence. */
const FRAMES_ENVELOPE = [
  '<path>/home/node/videos/clip.mp4</path>',
  '<type>video-frames</type>',
  '<content>',
  '3 JPEG frames from a 00:10.0 video (1036x1280, 25 fps, h264, audio: no).',
  'Frames every 2 s, 512 px wide; first frame 00:00.0, last frame 00:04.0.',
  'frame 1 @ 00:00.0; frame 2 @ 00:02.0; frame 3 @ 00:04.0',
  'Frames cover 00:00.0–00:06.0 (last sample 00:04.0); 00:04.0 remains — to continue the same file call video_frames with …',
  '</content>',
].join('\n')

/** Metadata the Host persists for a three-frame result. */
const FRAMES_META = {
  path: '/home/node/videos/clip.mp4',
  durationSec: 10,
  width: 1036,
  height: 1280,
  images: 3,
  sheet: false,
  startSec: 0,
  coveredEndSec: 4,
  remainingSec: 4,
}

/** Let queued promise callbacks run so the loader resolves between render passes. */
async function settle() {
  await new Promise(resolve => setTimeout(resolve, 0))
  await new Promise(resolve => setTimeout(resolve, 0))
}

/**
 * Build Tool view props for one render.
 * @param {{ expanded?: boolean, t: Function, loadImage?: Function }} options - disclosure state, localizer, and loader.
 * @param {object} [overrides] - stage-specific prop overrides.
 * @returns {object} the props.
 */
function cardProps(options, overrides = {}) {
  let open = options.expanded === true
  return {
    phase: 'preparing',
    block: {},
    toolName: 'video_frames',
    callId: 'call-1',
    cwd: '/home/node/workspace/mark',
    home: '/home/node',
    openFile() {},
    inspect: undefined,
    loadImage: options.loadImage ?? Object.assign(async attachment => `blob:${attachment.attachmentId}`, { peek: () => undefined }),
    useDisclosure: () => ({
      get expanded() {
        return open
      },
      setExpanded(value) {
        open = value
      },
      toggle() {
        open = !open
      },
    }),
    t: options.t,
    ...overrides,
  }
}

// -------------------------------------------------------------------- tests --

test('the module registers the video_frames card in tool.call.toolview', async () => {
  const { plugin, definition } = await loadPlugin()
  assert.deepEqual(plugin.inject, ['slots', 'locale'])
  assert.equal(definition.id, 'dsh-video-frames')

  const { effects, dictionaries, registrations, injections } = mount(plugin)
  assert.ok(effects.some(effect => effect.label === 'video-frames: dictionaries'), 'the dictionaries are registered as one effect')
  assert.ok(dictionaries.has('video-frames'), 'the dictionaries land in the plugin namespace')

  const card = registrations.find(entry => entry.options.name === 'tool.call.toolview')
  assert.ok(card, 'the keyed Tool view is registered')
  assert.equal(card.options.key, 'video_frames', 'the key is the wire tool name')
  assert.equal(card.options.locale, 'video-frames', 'the view is localized from its own namespace')
  assert.equal(typeof card.component, 'function')
  assert.equal(card.options.children, undefined, 'tool.call.images stays owned by the read_image entry')
  assert.deepEqual(injections.map(entry => entry.name), ['tool.call.toolview'])
  assert.equal(typeof injections[0].effect, 'object', 'the injection yielded the registration')
})

test('both dictionaries carry every key the card renders', async () => {
  const { plugin } = await loadPlugin()
  const { dictionaries } = mount(plugin)
  const dicts = dictionaries.get('video-frames')
  const required = [
    'title', 'status.running', 'status.done', 'error.noText',
    'action.expand', 'action.collapse', 'action.close', 'preview.label',
    'image.alt', 'image.sheetAlt', 'image.loading', 'image.failed',
    'summary.frame', 'summary.frames', 'summary.tile', 'summary.tiles',
    'coverage.covered', 'coverage.whole', 'coverage.remaining', 'coverage.saved', 'coverage.point',
  ]
  for (const language of ['en', 'ru']) {
    assert.ok(dicts[language], `${language} dictionary present`)
    for (const key of required) {
      assert.equal(typeof dicts[language][key], 'string', `${language}.${key}`)
      assert.ok(dicts[language][key].length > 0, `${language}.${key} is not empty`)
    }
  }
  assert.equal(translate(dicts.en, 'image.alt', { index: 2, total: 3 }), 'Frame 2 of 3')
  assert.equal(translate(dicts.ru, 'image.alt', { index: 2, total: 3 }), 'Кадр 2 из 3')
})

test('a preparing call shows the streamed file name and a running status', async () => {
  const { component, t } = await mountCard()
  const renderer = createRenderer(component)
  const tree = renderer.render(cardProps({ t }, {
    phase: 'preparing',
    block: { args: fakeArgs({ file_path: '/home/node/videos/clip.mp4' }) },
  }))
  const text = visibleText(tree)
  assert.match(text, /Watch video/u)
  assert.match(text, /clip\.mp4/u, 'the basename is shown, not the whole path')
  assert.match(text, /Running/u)
  assert.equal(collect(tree, byClass('vf-thumb')).length, 0, 'a running call has no gallery')
  assert.equal(find(tree, byClass('vf-body')), undefined, 'a running call has no body')
  assert.equal(find(tree, byClass('vf-head')).props.role, undefined, 'a running call is not a disclosure')
})

test('the title carries the full name and lets CSS be the single truncation point', async () => {
  const { component, t } = await mountCard()
  const long = `${'a'.repeat(60)}.mp4`
  const path = `/home/node/videos/${long}`
  const tree = createRenderer(component).render(cardProps({ t }, {
    phase: 'start',
    block: { args: fakeArgs({ file_path: path }) },
  }))
  const title = find(tree, byClass('vf-title'))
  assert.ok(title, 'the title is rendered')
  const name = find(tree, byClass('vf-title-name'))
  assert.equal(String(name.children[0] ?? ''), long, 'the file name is not pre-truncated in JavaScript')
  assert.equal(title.props.title, path, 'the full path stays available on hover')
  assert.match(visibleText(title), /Watch video/u, 'the title names the action before the file')

  const named = createRenderer(component).render(cardProps({ t }, {
    phase: 'start',
    block: { args: fakeArgs({ file_path: '/home/node/videos/clip.mp4' }) },
  }))
  assert.match(visibleText(named), /Watch video\s*:\s*clip\.mp4/u, 'the title reads "Watch video: <file>"')
})

test('a settled result renders one thumbnail per image and the meta summary', async () => {
  const { component, t, openCalls } = await mountCard()
  const loadCalls = []
  const loadImage = Object.assign(async (attachment) => {
    loadCalls.push(attachment.attachmentId)
    return `blob:${attachment.attachmentId}`
  }, { peek: () => undefined })
  const block = {
    kind: 'tool-result',
    args: fakeArgs({ file_path: '/home/node/videos/clip.mp4' }),
    content: [
      { type: 'text', text: FRAMES_ENVELOPE },
      imageBlock('frame-1', 1036, 1280),
      imageBlock('frame-2', 1036, 1280),
      imageBlock('frame-3', 1036, 1280),
    ],
    isError: false,
    meta: FRAMES_META,
  }
  const renderer = createRenderer(component)

  const collapsed = renderer.render(cardProps({ t, loadImage }, { phase: 'result', block }))
  assert.equal(collect(collapsed, byClass('vf-thumb')).length, 0, 'the body starts collapsed')
  assert.match(
    visibleText(collapsed),
    /3 frames . 00:00\.0–00:04\.0 of 00:10\.0 . 1036.1280/u,
    'the summary names the sampled slice, not just the file duration',
  )

  const loading = renderer.render(cardProps({ t, loadImage, expanded: true }, { phase: 'result', block }))
  const placeholders = collect(loading, byClass('vf-thumb'))
  assert.equal(placeholders.length, 3, 'one thumbnail per image block')
  assert.equal(collect(loading, byClass('vf-image-loading')).length, 3, 'a placeholder shows while the loader runs')
  assert.equal(collect(loading, node => node.type === 'img').length, 0)

  await settle()
  assert.deepEqual(loadCalls, ['frame-1', 'frame-2', 'frame-3'], 'every frame goes through the Gateway loader')

  const loaded = renderer.render(cardProps({ t, loadImage, expanded: true }, { phase: 'result', block }))
  const images = collect(loaded, node => node.type === 'img')
  assert.equal(images.length, 3)
  assert.deepEqual(images.map(node => node.props.src), ['blob:frame-1', 'blob:frame-2', 'blob:frame-3'])
  assert.equal(images[0].props.alt, 'Frame 1 of 3', 'the thumbnail is described in the active language')
  assert.match(visibleText(loaded), /Covered 00:00\.0–00:04\.0 . 00:04\.0 remains/u,
    'the localized coverage line comes from the persisted window facts')
  assert.doesNotMatch(visibleText(loaded), /to continue the same file call/u,
    'the model-facing continuation instruction is never printed to the reader')

  const firstThumb = collect(loaded, byClass('vf-thumb'))[0]
  firstThumb.props.onClick()
  const opened = renderer.render(cardProps({ t, loadImage, expanded: true }, { phase: 'result', block }))
  const modal = find(opened, byClass('vf-modal'))
  assert.ok(modal, 'a thumbnail click opens the in-app lightbox')
  assert.equal(modal.props.role, 'dialog')
  assert.equal(modal.props['aria-modal'], 'true')
  const modalImage = find(modal, node => node.type === 'img')
  assert.equal(modalImage.props.src, 'blob:frame-1', 'the lightbox shows the full frame that was clicked')
  assert.equal(openCalls.length, 0, 'the card no longer opens a browser tab')

  find(opened, byClass('vf-backdrop')).props.onClick()
  const closed = renderer.render(cardProps({ t, loadImage, expanded: true }, { phase: 'result', block }))
  assert.equal(find(closed, byClass('vf-modal')), undefined, 'a backdrop click closes the lightbox')
})

test('Escape closes the lightbox and the page regains its scroll and focus', async () => {
  const { component, t, documentListeners } = await mountCard()
  const loadImage = Object.assign(() => 'blob:frame-1', { peek: () => 'blob:frame-1' })
  const block = {
    kind: 'tool-result',
    args: fakeArgs({ file_path: '/home/node/videos/clip.mp4' }),
    content: [FRAMES_ENVELOPE, imageBlock('frame-1', 320, 240)],
    isError: false,
    meta: { path: '/home/node/videos/clip.mp4', durationSec: 10, width: 320, height: 240, images: 1, sheet: false, startSec: 0, coveredEndSec: 10 },
  }
  const renderer = createRenderer(component)
  const props = cardProps({ t, loadImage, expanded: true }, { phase: 'result', block })
  renderer.render(props)
  globalThis.document.body.style.overflow = 'scroll'

  find(renderer.render(props), byClass('vf-thumb')).props.onClick()
  renderer.render(props)
  assert.equal(globalThis.document.body.style.overflow, 'hidden', 'the page behind stops scrolling while open')
  assert.ok(documentListeners.has('keydown'), 'an Escape listener is installed')

  documentListeners.get('keydown')({ key: 'Escape' })
  const closed = renderer.render(props)
  assert.equal(find(closed, byClass('vf-modal')), undefined, 'Escape closes the lightbox')
  assert.equal(globalThis.document.body.style.overflow, 'scroll', 'the previous scroll setting comes back')
  assert.ok(!documentListeners.has('keydown'), 'the Escape listener is removed on close')
})

test('a one-frame result reads "1 frame", not the plural summary', async () => {
  const { component, t } = await mountCard()
  const loadImage = Object.assign(() => 'blob:only', { peek: () => 'blob:only' })
  const block = {
    kind: 'tool-result',
    args: fakeArgs({ file_path: '/home/node/videos/clip.mp4', max_frames: 1 }),
    content: [
      { type: 'text', text: '<path>/home/node/videos/clip.mp4</path>\n<type>video-frames</type>\n<content>\n1 JPEG frames from a 00:10.0 video.\nFrames cover the whole requested range 00:00.0–00:10.0 (last sample 00:00.0).\n</content>' },
      imageBlock('frame-1', 320, 240),
    ],
    isError: false,
    meta: { path: '/home/node/videos/clip.mp4', durationSec: 10, width: 320, height: 240, images: 1, sheet: false, startSec: 0, coveredEndSec: 10 },
  }
  const tree = createRenderer(component).render(cardProps({ t, loadImage, expanded: false }, { phase: 'result', block }))
  assert.match(visibleText(tree), /1 frame . 00:10\.0 . 320.240/u)
})

test('a contact-sheet result renders one single gallery tile and its tile summary', async () => {
  const { component, t } = await mountCard()
  const loadImage = Object.assign(() => {
    throw new Error('a cached URL must not be loaded again')
  }, { peek: attachment => `blob:cached-${attachment.attachmentId}` })
  const block = {
    kind: 'tool-result',
    args: fakeArgs({ file_path: '/home/node/videos/long.mp4', mode: 'sheet' }),
    content: [
      { type: 'text', text: '<path>/home/node/videos/long.mp4</path>\n<type>video-frames</type>\n<content>\nOne contact sheet with 6 tiles from a 00:30.0 video.\nTiles cover the whole requested range 00:00.0–00:30.0 (last sample 00:30.0).\n</content>' },
      imageBlock('sheet-1', 1280, 720),
    ],
    isError: false,
    meta: { path: '/home/node/videos/long.mp4', durationSec: 30, width: 1280, height: 720, images: 1, sheet: true, tiles: 6, startSec: 0, coveredEndSec: 30, remainingSec: 0 },
  }
  const tree = createRenderer(component).render(cardProps({ t, loadImage, expanded: true }, { phase: 'result', block }))
  assert.match(visibleText(tree), /6 tiles . 00:30\.0 . 1280.720/u, 'sheet mode counts tiles, not images')
  const gallery = find(tree, byClass('vf-gallery'))
  assert.equal(gallery.props['data-single'], 'true', 'a contact sheet is not cropped into a grid cell')
  const thumbs = collect(tree, byClass('vf-thumb'))
  assert.equal(thumbs.length, 1)
  const image = find(tree, node => node.type === 'img')
  assert.equal(image.props.src, 'blob:cached-sheet-1', 'the synchronous cache read skips the loader')
  assert.match(visibleText(tree), /Covered the whole clip 00:00\.0–00:30\.0/u)
})

test('a failed thumbnail retries on click instead of becoming a dead control', async () => {
  const { component, t } = await mountCard()
  let attempts = 0
  const loadImage = Object.assign(async () => {
    attempts += 1
    if (attempts === 1) throw new Error('network down')
    return 'blob:recovered'
  }, { peek: () => undefined })
  const block = {
    kind: 'tool-result',
    args: fakeArgs({ file_path: '/home/node/videos/clip.mp4' }),
    content: [FRAMES_ENVELOPE, imageBlock('frame-1', 320, 240)],
    isError: false,
    meta: FRAMES_META,
  }
  const renderer = createRenderer(component)
  const props = cardProps({ t, loadImage, expanded: true }, { phase: 'result', block })

  renderer.render(props)
  await settle()
  const failed = renderer.render(props)
  const thumb = find(failed, byClass('vf-thumb'))
  assert.equal(thumb.props['data-state'], 'failed')
  assert.equal(thumb.props['aria-busy'], undefined)
  assert.match(String(thumb.props['aria-label']), /Unavailable/u, 'the failed state is announced')
  assert.notEqual(thumb.props.disabled, true, 'a failed frame stays focusable and clickable')

  thumb.props.onClick()
  renderer.render(props)
  await settle()
  const recovered = renderer.render(props)
  const image = find(recovered, node => node.type === 'img')
  assert.ok(image, 'the retry loads the frame')
  assert.equal(image.props.src, 'blob:recovered')
  assert.equal(attempts, 2, 'the click re-ran the loader exactly once more')
})

test('a failed call that still carried frames keeps its reason visible above the gallery', async () => {
  const { component, t } = await mountCard()
  const loadImage = Object.assign(() => 'blob:frame-1', { peek: () => 'blob:frame-1' })
  const block = {
    kind: 'tool-result',
    args: fakeArgs({ file_path: '/home/node/videos/clip.mp4' }),
    content: [
      { type: 'text', text: 'the model refused image input' },
      imageBlock('frame-1', 320, 240),
    ],
    isError: true,
    error: { name: 'VideoFramesError', code: 'VIDEO_UNSUPPORTED_MODEL' },
    meta: FRAMES_META,
  }
  const tree = createRenderer(component).render(cardProps({ t, loadImage, expanded: true }, { phase: 'result', block }))
  const error = find(tree, byClass('vf-error'))
  assert.ok(error, 'the failure reason is rendered')
  assert.match(visibleText(error), /the model refused image input/u)
  assert.ok(find(tree, byClass('vf-gallery')), 'the frames that did arrive stay visible')
})

test('Tab inside the lightbox is consumed so focus cannot leave the dialog', async () => {
  const { component, t } = await mountCard()
  const loadImage = Object.assign(() => 'blob:frame-1', { peek: () => 'blob:frame-1' })
  const block = {
    kind: 'tool-result',
    args: fakeArgs({ file_path: '/home/node/videos/clip.mp4' }),
    content: [FRAMES_ENVELOPE, imageBlock('frame-1', 320, 240)],
    isError: false,
    meta: FRAMES_META,
  }
  const renderer = createRenderer(component)
  const props = cardProps({ t, loadImage, expanded: true }, { phase: 'result', block })
  renderer.render(props)
  find(renderer.render(props), byClass('vf-thumb')).props.onClick()
  const opened = renderer.render(props)
  const modal = find(opened, byClass('vf-modal'))
  let prevented = false
  modal.props.onKeyDown({ key: 'Tab', preventDefault: () => { prevented = true } })
  assert.equal(prevented, true, 'Tab is held inside the modal')
  let ignored = false
  modal.props.onKeyDown({ key: 'a', preventDefault: () => { ignored = true } })
  assert.equal(ignored, false, 'other keys pass through')
})

test('a failed call shows the error text and no gallery', async () => {
  const { component, t } = await mountCard()
  const reason = 'ffmpeg failed to decode "/home/node/videos/broken.mp4": invalid data\nsecond line of the message'
  const block = {
    kind: 'tool-result',
    args: fakeArgs({ file_path: '/home/node/videos/broken.mp4' }),
    content: [{ type: 'text', text: reason }],
    isError: true,
    error: { name: 'VideoFramesError', code: 'VIDEO_DECODE_FAILED', reason },
  }
  const tree = createRenderer(component).render(cardProps({ t, expanded: true }, { phase: 'result', block }))
  const status = find(tree, byClass('vf-summary'))
  assert.equal(status.props['data-error'], 'true', 'the status is painted with the error token')
  assert.equal(visibleText(status), 'ffmpeg failed to decode "/home/node/videos/broken.mp4": invalid data',
    'the summary keeps the first line of the failure')
  assert.equal(collect(tree, byClass('vf-thumb')).length, 0, 'an error result renders no gallery')
  const body = visibleText(find(tree, byClass('vf-error')))
  assert.match(body, /second line of the message/u, 'the body keeps the whole reason')
})

test('a failure without any message stays collapsed and says so', async () => {
  const { component, t } = await mountCard()
  const block = { kind: 'tool-result', args: undefined, content: [], isError: true }
  const tree = createRenderer(component).render(cardProps({ t, expanded: true }, { phase: 'result', block }))
  assert.equal(visibleText(find(tree, byClass('vf-summary'))), 'The call failed without a message')
  assert.equal(find(tree, byClass('vf-body')), undefined, 'nothing to show means no disclosure')
  assert.equal(find(tree, byClass('vf-head')).props.role, undefined)
})

test('an empty or metadata-less result still renders its summary row', async () => {
  const { component, t } = await mountCard()
  const renderer = createRenderer(component)
  const blocks = [
    { kind: 'tool-result', args: undefined, content: [], isError: false },
    { kind: 'tool-result', args: fakeArgs({}), content: [], isError: false, meta: 'not-an-object' },
    { kind: 'tool-result', args: fakeArgs({}), content: [], isError: false, meta: { durationSec: 'ten', width: -1 } },
    { kind: 'tool-result', args: fakeArgs({ file_path: '/home/node/videos/clip.mp4' }), content: [], isError: false, meta: null },
  ]
  for (const block of blocks) {
    const tree = renderer.render(cardProps({ t, expanded: true }, { phase: 'result', block }))
    assert.match(visibleText(tree), /Watch video/u)
    assert.match(visibleText(tree), /Done/u, 'an unusable meta falls back to the done status')
    assert.equal(collect(tree, byClass('vf-thumb')).length, 0)
    assert.equal(find(tree, byClass('vf-body')), undefined)
  }
})

test('a result without presentation facts still summarizes what the tool returned', async () => {
  const { component, t } = await mountCard()
  const loadImage = Object.assign(() => 'blob:frame-1', { peek: () => 'blob:frame-1' })
  const block = {
    kind: 'tool-result',
    args: fakeArgs({ file_path: '/home/node/videos/clip.mp4' }),
    content: [{ type: 'text', text: FRAMES_ENVELOPE }, imageBlock('frame-1', 1036, 1280)],
    isError: false,
    meta: { path: '/home/node/videos/clip.mp4' },
  }
  const tree = createRenderer(component).render(cardProps({ t, loadImage, expanded: true }, { phase: 'result', block }))
  const summary = find(tree, byClass('vf-summary'))
  assert.equal(String(summary.children[0] ?? ''), '3 frames · 00:10.0 · 1036×1280',
    'the header line of the recorded result feeds the summary when old metadata lacks facts')
  const coverage = find(tree, byClass('vf-coverage'))
  assert.ok(coverage, 'legacy results keep a coverage line')
  assert.doesNotMatch(visibleText(coverage), /to continue the same file call/u,
    'the model-facing continuation instruction is cut off')
})

test('the file name is plain text, not a link', async () => {
  const { component, t } = await mountCard()
  const block = {
    kind: 'tool-result',
    args: fakeArgs({ file_path: '/home/node/workspace/mark/tmp/video.mp4' }),
    content: [{ type: 'text', text: FRAMES_ENVELOPE.replace('clip.mp4', 'video.mp4') }, imageBlock('frame-1', 320, 240)],
    isError: false,
    meta: { ...FRAMES_META, path: '/home/node/workspace/mark/tmp/video.mp4' },
  }
  const tree = createRenderer(component).render(cardProps({ t }, { phase: 'result', block }))
  assert.equal(find(tree, byClass('vf-file-link')), undefined, 'no link affordance on the name')
  assert.equal(find(tree, node => node.type === 'button' && byClass('vf-title-name')(node)), undefined)
  const name = find(tree, byClass('vf-title-name'))
  assert.equal(String(name.children[0] ?? ''), 'video.mp4', 'the name is the basename of the called path')
})

test('an attached video keeps its real stored file name in the title', async () => {
  const { component, t } = await mountCard()
  const attached = '/home/node/.dsh/attachments/v1/files/24/245f8016/! @dvachannel @rand2ch @ru2ch_ban !.mp4'
  const tree = createRenderer(component).render(cardProps({ t }, {
    phase: 'start',
    block: { args: fakeArgs({ file_path: attached }) },
  }))
  const name = find(tree, byClass('vf-title-name'))
  assert.equal(String(name.children[0] ?? ''), '! @dvachannel @rand2ch @ru2ch_ban !.mp4',
    'the attachment leaf name is used verbatim, so the real file name is what the card shows')
  assert.equal(find(tree, byClass('vf-title')).props.title, attached, 'the full stored path stays on hover')
})

test('the coverage line names how many files were saved', async () => {
  const { component, t } = await mountCard()
  const block = {
    kind: 'tool-result',
    args: fakeArgs({ file_path: '/home/node/videos/clip.mp4', save_to: 'frames' }),
    content: [{ type: 'text', text: FRAMES_ENVELOPE }, imageBlock('frame-1', 1036, 1280)],
    isError: false,
    meta: { ...FRAMES_META, saved: 3 },
  }
  const tree = createRenderer(component).render(cardProps({ t, expanded: true }, { phase: 'result', block }))
  assert.match(visibleText(find(tree, byClass('vf-coverage'))), /saved 3 files/u)
})

test('the summary shows the covered span of a partial window', async () => {
  const { component, t } = await mountCard()
  const block = {
    kind: 'tool-result',
    args: fakeArgs({ file_path: '/home/node/videos/clip.mp4', start: 30, end: 48, interval_sec: 1.4, mode: 'sheet' }),
    content: [{ type: 'text', text: '<path>/home/node/videos/clip.mp4</path>\n<type>video-frames</type>\n<content>\nOne contact sheet with 13 tiles from a 00:54.7 video.\nTiles cover 00:30.0–00:48.0 (last sample 00:46.8); 00:06.7 remains.\n</content>' }, imageBlock('sheet-2', 1280, 720)],
    isError: false,
    meta: {
      path: '/home/node/videos/clip.mp4', durationSec: 54.7, width: 854, height: 480,
      images: 1, sheet: true, tiles: 13, startSec: 30, coveredEndSec: 46.8, intervalSec: 1.4, remainingSec: 6.7,
    },
  }
  const tree = createRenderer(component).render(cardProps({ t }, { phase: 'result', block }))
  assert.match(
    visibleText(find(tree, byClass('vf-summary'))),
    /13 tiles . 00:30\.0–00:48\.2 of 00:54\.7 . 854.480/u,
    'the summary names the sampled window and the total duration',
  )
})

test('a cropped single frame reads as a point sample', async () => {
  const { component, t } = await mountCard()
  const block = {
    kind: 'tool-result',
    args: fakeArgs({ file_path: '/home/node/videos/clip.mp4', time: 5, crop: '100,50,200,100', zoom: 2 }),
    content: [
      { type: 'text', text: '<path>/home/node/videos/clip.mp4</path>\n<type>video-frames</type>\n<content>\n1 frame from a 00:10.0 video.\nframe 1 @ 00:05.0; source crop x=100 y=50 200x100, 2× zoom, 400 px wide.\nThis is a point sample at 00:05.0.\n</content>' },
      imageBlock('crop-1', 400, 200),
    ],
    isError: false,
    meta: { path: '/home/node/videos/clip.mp4', durationSec: 10, width: 640, height: 360, images: 1, sheet: false, startSec: 5, coveredEndSec: 5, remainingSec: 0, cropped: true },
  }
  const tree = createRenderer(component).render(cardProps({ t, expanded: true }, { phase: 'result', block }))
  assert.match(visibleText(find(tree, byClass('vf-coverage'))), /Point sample at 00:05\.0/u)
  assert.match(visibleText(find(tree, byClass('vf-summary'))), /1 frame . 00:05\.0 . 640.360/u,
    'a cropped frame summarizes as its own timestamp')
})

test('the leading slot renders the tool glyph and the hover chevron like host rows', async () => {
  const { component, t } = await mountCard()
  const tree = createRenderer(component).render(cardProps({ t }, {
    phase: 'start',
    block: { args: fakeArgs({ file_path: '/home/node/videos/clip.mp4' }) },
  }))
  const leading = find(tree, byClass('vf-leading'))
  assert.ok(leading, 'the leading slot exists')
  assert.ok(find(leading, byClass('vf-icon')), 'the idle tool glyph is rendered')
  assert.ok(find(leading, byClass('vf-chevron')), 'the disclosure chevron is rendered in the same slot')
})

test('an empty block and a text-only result do not break the render', async () => {
  const { component, t } = await mountCard()
  const renderer = createRenderer(component)
  const empty = renderer.render(cardProps({ t }, { phase: 'result', block: {} }))
  assert.match(visibleText(empty), /Watch video/u)
  assert.match(visibleText(empty), /Done/u)

  const textOnly = renderer.render(cardProps({ t, expanded: true }, {
    phase: 'result',
    block: {
      kind: 'tool-result',
      args: fakeArgs({ file_path: '/home/node/videos/clip.mp4' }),
      content: [{ type: 'text', text: '<path>/home/node/videos/clip.mp4</path>\n<type>video-frames</type>\n<content>\nNo frames were extracted.\n</content>' }],
      isError: false,
    },
  }))
  assert.match(visibleText(find(textOnly, byClass('vf-coverage'))), /No frames were extracted/u,
    'a text-only result shows its notice in the body')
})
