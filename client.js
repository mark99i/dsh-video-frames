/**
 * `dsh-video-frames` — browser half.
 *
 * Claims the `video_frames` tool card in the chat and renders the frames the
 * Host extracted as a collapsible gallery. The summary row always shows the
 * file name and one settlement line: the running state, the presentation facts
 * the Host persisted (`12 frames · 00:10.0 · 1036×1280`), or the first line of a
 * failure. The expanded body loads every durable frame through the
 * Gateway-authorized `loadImage` the chat hands to the Tool view and opens the
 * original in a new tab on click.
 *
 * The official `read_image` view owns the shared `tool.call.images` child slot
 * (a second declaration throws at load), so this view draws its own gallery from
 * the result's image blocks rather than composing that slot. Only `react` is
 * required: no `@deepseek-ai/*` module reaches the browser bundle.
 */

window.__ModuleLoader__.load({
  id: 'dsh-video-frames',
  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement

    /** Locale namespace of every string this card renders. */
    const NS = 'video-frames'
    /** Prefixes of the model-facing coverage sentence the expanded body repeats. */
    const COVERAGE_PREFIXES = ['Covered ', 'Frames cover', 'Tiles cover']

    // ------------------------------------------------------------ locale ---

    /** English copy; the fallback for every language without its own dictionary. */
    const en = {
      'title': 'Watch video',
      'status.running': 'Running…',
      'status.done': 'Done',
      'error.noText': 'The call failed without a message',
      'action.expand': 'Expand',
      'action.collapse': 'Collapse',
      'action.close': 'Close',
      'preview.label': 'Frame preview',
      'image.alt': 'Frame {index} of {total}',
      'image.loading': 'Loading…',
      'image.failed': 'Unavailable',
      'summary.frame': 'frame',
      'summary.frames': 'frames',
      'summary.tile': 'tile',
      'summary.tiles': 'tiles',
      'image.sheetAlt': 'Contact sheet, {tiles} tiles',
      'coverage.covered': 'Covered {from}–{to}',
      'coverage.whole': 'Covered the whole clip {from}–{to}',
      'coverage.remaining': '{remaining} remains',
      'coverage.saved': 'saved {count} files',
      'coverage.point': 'Point sample at {time}',
      'summary.window': '{from}–{to} of {total}',
    }

    /** Russian copy. */
    const ru = {
      'title': 'Просмотр видео',
      'status.running': 'Выполняется…',
      'status.done': 'Готово',
      'error.noText': 'Вызов завершился ошибкой без сообщения',
      'action.expand': 'Развернуть',
      'action.collapse': 'Свернуть',
      'action.close': 'Закрыть',
      'preview.label': 'Просмотр кадра',
      'image.alt': 'Кадр {index} из {total}',
      'image.loading': 'Загрузка…',
      'image.failed': 'Недоступно',
      'summary.frame': 'кадр',
      'summary.frames': 'кадров',
      'summary.tile': 'плитка',
      'summary.tiles': 'плиток',
      'image.sheetAlt': 'Контактный лист, плиток: {tiles}',
      'coverage.covered': 'Покрыто {from}–{to}',
      'coverage.whole': 'Покрыт весь ролик {from}–{to}',
      'coverage.remaining': 'осталось {remaining}',
      'coverage.saved': 'сохранено {count}',
      'coverage.point': 'Точка: {time}',
      'summary.window': '{from}–{to} из {total}',
    }

    // ------------------------------------------------------------- style ---

    /**
     * The card's own stylesheet. Every class carries the `vf-` prefix and every
     * colour is a theme token, so the card follows the conversation palette in
     * both themes instead of pinning values. Rendered as a local `<style>` node
     * and therefore removed with the card.
     */
    const STYLES = [
      // Typography and row geometry copy the Host's Tool summary row
      // (dsh-client-ui-tool `.row`/`.title`/`.summary` plus the shared
      // DisclosureRow chrome) so this card reads as one more tool call: a
      // 24px row riding `--dsh-content-font-delta`, tertiary text that
      // brightens on hover, a 16px leading box with a 14px glyph, the 2x2
      // `label-caption` separator dot, and a truncating summary that fills the
      // row. No literal sizes or colours: the Settings font-size preference and
      // both themes reach the card through these variables and tokens.
      '.vf-card{display:flex;flex-direction:column;width:100%;min-width:0}',
      '.vf-head{display:flex;align-items:center;min-width:0;height:calc(24px + var(--dsh-content-font-delta, 0px));color:var(--dsw-alias-label-tertiary);transition:color .1s ease}',
      '.vf-head[data-expandable="true"]{cursor:pointer}',
      '.vf-head[data-expandable="true"]:hover{color:var(--dsw-alias-label-secondary)}',
      '.vf-head[data-expandable="true"]:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px;border-radius:4px}',
      // Host Tool-row leading slot: an idle tool glyph that fades into the
      // disclosure chevron on row hover (the same swap DisclosureRow performs),
      // so the call reads like bash or any other host tool before it is opened.
      '.vf-leading{position:relative;flex:none;width:calc(16px + var(--dsh-content-font-delta, 0px));height:calc(16px + var(--dsh-content-font-delta, 0px));display:inline-flex;align-items:center;justify-content:center;margin-right:6px;color:inherit}',
      '.vf-leading svg{width:calc(14px + var(--dsh-content-font-delta, 0px));height:calc(14px + var(--dsh-content-font-delta, 0px))}',
      '.vf-icon{display:inline-flex;align-items:center;justify-content:center;opacity:1;transition:opacity .1s ease}',
      '.vf-chevron{position:absolute;inset:0;margin:auto;display:inline-flex;align-items:center;justify-content:center;opacity:0;transition:opacity .1s ease, transform .15s ease}',
      '.vf-chevron svg{width:calc(10px + var(--dsh-content-font-delta, 0px));height:calc(10px + var(--dsh-content-font-delta, 0px))}',
      '.vf-head:hover .vf-icon{opacity:0}',
      '.vf-head:hover .vf-chevron{opacity:1}',
      '.vf-head:focus-visible .vf-icon{opacity:0}',
      '.vf-head:focus-visible .vf-chevron{opacity:1}',
      '.vf-chevron[data-open="true"]{transform:rotate(90deg)}',
      '.vf-title{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--dsh-content-font-size-secondary, 13px);line-height:calc(24px + var(--dsh-content-font-delta, 0px));font-weight:400;color:inherit}',
      '.vf-title-name{font-weight:400}',
      '.vf-sep{flex:none;width:2px;height:2px;border-radius:1px;margin:0 8px;background:var(--dsw-alias-label-caption)}',
      '.vf-summary{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--dsh-content-font-size-secondary, 13px);line-height:calc(24px + var(--dsh-content-font-delta, 0px));color:inherit}',
      '.vf-summary[data-error="true"]{color:var(--dsw-alias-state-error-primary)}',
      // Expanded content follows the Host card body: a small left indent and no
      // own panel, so the gallery sits in the conversation flow instead of a
      // second box inside the transcript.
      '.vf-body{margin:4px 0 4px 4px;min-width:0}',
      '.vf-gallery{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:8px}',
      '.vf-gallery[data-single="true"]{grid-template-columns:minmax(0,1fr)}',
      '.vf-thumb{display:flex;align-items:center;justify-content:center;width:100%;padding:0;overflow:hidden;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-tertiary);font-family:inherit;font-size:var(--dsh-content-font-size-secondary, 13px);cursor:zoom-in;appearance:none}',
      '.vf-thumb[data-state="loading"]{cursor:progress}',
      '.vf-thumb[data-state="failed"]{cursor:pointer;border-style:dashed}',
      '.vf-thumb[data-single="true"]{max-height:420px;}',
      '.vf-thumb:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary)}',
      '.vf-thumb:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
      '.vf-thumb img{display:block;width:100%;height:100%;object-fit:cover}',
      '.vf-thumb[data-single="true"] img{width:auto;max-width:100%;height:auto;max-height:420px;object-fit:contain}',
      '.vf-image-loading{padding:10px 8px}',
      '.vf-coverage{margin-top:4px;white-space:pre-wrap;overflow-wrap:anywhere;font:var(--dsw-font-markdown-code-block-small);color:var(--dsw-alias-label-tertiary)}',
      '.vf-error{margin:0;white-space:pre-wrap;overflow-wrap:anywhere;font:var(--dsw-font-markdown-code-block-small);color:var(--dsw-alias-state-error-primary)}',
      // A lightbox scrim needs translucency, which the opaque `--dsw-alias-*`
      // surfaces cannot express: a themed `color-mix` over the overlay colour is
      // the closest token-derived value, with a neutral scrim as fallback.
      '.vf-backdrop{position:fixed;inset:0;z-index:1000;display:flex;align-items:center;justify-content:center;padding:24px;overscroll-behavior:contain;background:var(--dsw-alias-bg-mask-drop)}',
      '.vf-modal{position:relative;display:flex;align-items:center;justify-content:center;max-width:min(92vw,1280px);max-height:92vh;padding:12px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-base)}',
      '.vf-modal img{display:block;max-width:100%;max-height:calc(92vh - 48px);object-fit:contain;border-radius:6px}',
      '.vf-modal-close{position:absolute;top:8px;right:8px;width:36px;height:36px;display:grid;place-items:center;padding:0;border:1px solid var(--dsw-alias-border-l1);border-radius:999px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);font:inherit;font-size:16px;line-height:1;cursor:pointer;appearance:none}',
      '.vf-modal-close:hover{background:var(--dsw-alias-interactive-bg-hover)}',
      '.vf-modal-close:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}',
    ].join('\n')

    // ----------------------------------------------------------- reading ---

    /**
     * Whether a wire value is a plain record.
     * @param {unknown} value - unvalidated wire value.
     * @returns {boolean} true for a non-null, non-array object.
     */
    function isRecord(value) {
      return typeof value === 'object' && value !== null && !Array.isArray(value)
    }

    /**
     * Whether a wire value is a usable pixel or count measure.
     * @param {unknown} value - unvalidated wire value.
     * @returns {boolean} true for a positive integer.
     */
    function positiveInteger(value) {
      return typeof value === 'number' && Number.isInteger(value) && value > 0
    }

    /**
     * Read one string argument through the lazy `PartialArguments` view.
     * A preparing call carries partial text and an absent view answers
     * `undefined`; parsing `argsRaw` is explicitly not this card's job.
     * @param {unknown} args - `block.args` of any stage.
     * @param {string} key - argument name.
     * @returns {string | undefined} the value, or undefined when absent or not a string.
     */
    function argumentsText(args, key) {
      if (args === undefined || args === null || typeof args.text !== 'function') return undefined
      try {
        const value = args.text(key)
        return typeof value === 'string' ? value : undefined
      } catch {
        return undefined
      }
    }

    /**
     * Take the last path segment of a workspace or POSIX/Windows path.
     * @param {string} path - path recorded by the call or the result metadata.
     * @returns {string | null} the base name, or null for an empty path.
     */
    function baseName(path) {
      const trimmed = path.trim().replace(/[\\/]+$/u, '')
      if (trimmed === '') return null
      const cut = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
      const name = cut === -1 ? trimmed : trimmed.slice(cut + 1)
      return name === '' ? trimmed : name
    }

    /**
     * Format seconds as the envelope and the summary row do (`00:10.0`).
     * @param {number} seconds - non-negative duration.
     * @returns {string} `mm:ss.s`, or `h:mm:ss.s` past one hour.
     */
    function formatSeconds(seconds) {
      const total = Math.max(0, Math.round(seconds * 10) / 10)
      const hours = Math.floor(total / 3600)
      const minutes = Math.floor((total % 3600) / 60)
      const rest = total % 60
      const restText = rest.toFixed(1).padStart(4, '0')
      return hours > 0
        ? `${String(hours)}:${String(minutes).padStart(2, '0')}:${restText}`
        : `${String(minutes).padStart(2, '0')}:${restText}`
    }

    /**
     * Narrow the Host-persisted `presentationMeta` of a settled result.
     * Every field arrives unvalidated on replay, so any mismatch declines to the
     * `status.done` fallback rather than throwing. Sheet mode must name its tile
     * count: `images` counts the contact sheet itself and cannot stand in for it.
     * @param {unknown} meta - `block.meta` of unknown shape.
     * @returns {{ sheet: boolean, images: number, tiles?: number, durationSec: number, width: number, height: number } | null} the facts, or null when unusable.
     */
    function presentation(meta) {
      if (!isRecord(meta)) return null
      const { durationSec, width, height, images, sheet, tiles, startSec, coveredEndSec, remainingSec, intervalSec, saved, cropped } = meta
      if (typeof durationSec !== 'number' || !Number.isFinite(durationSec) || durationSec < 0) return null
      if (!positiveInteger(width) || !positiveInteger(height) || !positiveInteger(images)) return null
      if (typeof sheet !== 'boolean') return null
      const coverage = typeof startSec === 'number' && Number.isFinite(startSec)
        && typeof coveredEndSec === 'number' && Number.isFinite(coveredEndSec)
        ? {
          startSec,
          coveredEndSec,
          ...(typeof intervalSec === 'number' && Number.isFinite(intervalSec) && intervalSec > 0
            ? { intervalSec }
            : {}),
          ...(typeof remainingSec === 'number' && Number.isFinite(remainingSec) && remainingSec > 0
            ? { remainingSec }
            : {}),
        }
        : {}
      if (sheet) {
        if (!positiveInteger(tiles)) return null
        return { sheet: true, images, tiles, durationSec, width, height, ...coverage, cropped: cropped === true, ...(positiveInteger(saved) ? { saved } : {}) }
      }
      return { sheet: false, images, durationSec, width, height, ...coverage, cropped: cropped === true, ...(positiveInteger(saved) ? { saved } : {}) }
    }

    /**
     * Read the resolved display path out of result metadata, defensively.
     * @param {unknown} meta - `block.meta` of unknown shape.
     * @returns {string | undefined} the recorded path, when it is a non-empty string.
     */
    function recordedPath(meta) {
      if (!isRecord(meta)) return undefined
      const { path } = meta
      return typeof path === 'string' && path !== '' ? path : undefined
    }

    /**
     * Narrow the durable image references carried by the result content.
     * The reference is opaque and provider-owned, so the card checks only that a
     * usable id and an image media type are present and hands the original
     * object to `loadImage` untouched; a malformed block is skipped, not fatal.
     * @param {unknown} content - settled result content blocks.
     * @returns {{ attachment: object, width?: number, height?: number }[]} the references in result order.
     */
    function imagesFromContent(content) {
      if (!Array.isArray(content)) return []
      const images = []
      for (const part of content) {
        if (!isRecord(part) || part.type !== 'image') continue
        const { attachment } = part
        if (!isRecord(attachment)) continue
        const { attachmentId, mediaType, width, height } = attachment
        if (typeof attachmentId !== 'string' || attachmentId === '') continue
        if (typeof mediaType !== 'string' || !mediaType.startsWith('image/')) continue
        images.push({
          attachment,
          ...(positiveInteger(width) ? { width } : {}),
          ...(positiveInteger(height) ? { height } : {}),
        })
      }
      return images
    }

    /**
     * Collect the text of every text block, in order.
     * @param {unknown} content - settled result content blocks.
     * @returns {string[]} the text payloads.
     */
    function textBlocks(content) {
      if (!Array.isArray(content)) return []
      const texts = []
      for (const part of content) {
        if (isRecord(part) && part.type === 'text' && typeof part.text === 'string') texts.push(part.text)
      }
      return texts
    }

    /**
     * Build the reader-facing coverage line from the persisted window facts.
     * The envelope's own coverage sentence is model-facing English (it carries
     * the continuation call parameters), so the card never prints it: this line
     * is localized, names only the covered span, and adds the remaining time when
     * the call stopped short of the requested range.
     * @param {object} meta - narrowed presentation metadata.
     * @param {(key: string, params?: Record<string, unknown>) => string} t - localizer.
     * @returns {string | null} the coverage line, or null when the Host sent none.
     */
    function coverageText(meta, t) {
      if (meta.cropped === true && typeof meta.startSec === 'number') {
        const point = t('coverage.point', { time: formatSeconds(meta.startSec) })
        return positiveInteger(meta.saved) ? `${point} · ${t('coverage.saved', { count: meta.saved })}` : point
      }
      if (typeof meta.startSec !== 'number' || typeof meta.coveredEndSec !== 'number') return null
      const from = formatSeconds(meta.startSec)
      const to = formatSeconds(meta.coveredEndSec)
      const base = meta.remainingSec === undefined
        ? t('coverage.whole', { from, to })
        : `${t('coverage.covered', { from, to })} · ${t('coverage.remaining', { remaining: formatSeconds(meta.remainingSec) })}`
      return positiveInteger(meta.saved) ? `${base} · ${t('coverage.saved', { count: meta.saved })}` : base
    }

    /**
     * Keep the text a text-only result adds outside the model-facing envelope.
     * Envelope markers and the coverage sentence (rendered separately) are
     * dropped; an empty result answers null so the card stays collapsed.
     * @param {unknown} content - settled result content blocks.
     * @returns {string | null} the reader-facing text, or null when there is none.
     */
    function visibleText(content) {
      const lines = []
      for (const text of textBlocks(content)) {
        for (const raw of text.split('\n')) {
          const line = raw.trim()
          if (line === '') continue
          if (line.startsWith('<path>') || line.startsWith('<type>') || line === '<content>' || line === '</content>') continue
          if (COVERAGE_PREFIXES.some(prefix => line.startsWith(prefix))) continue
          lines.push(line)
        }
      }
      return lines.length > 0 ? lines.join('\n') : null
    }

    /**
     * Explain a settled failure: the Hosts' reason first, then the first text
     * block, then the error name. `line` is what the summary row can show and
     * always has text; `full` stays null when no source text exists at all, which
     * leaves the card collapsed instead of expanding an empty body.
     * @param {object} block - settled result block.
     * @param {(key: string, params?: Record<string, unknown>) => string} t - localizer.
     * @returns {{ full: string | null, line: string }} the body text and its first line.
     */
    function errorDetails(block, t) {
      const error = isRecord(block.error) ? block.error : null
      const reason = error !== null && typeof error.reason === 'string' ? error.reason.trim() : ''
      const fallback = textBlocks(block.content).map(text => text.trim()).find(text => text !== '')
      const name = error !== null && typeof error.name === 'string' ? error.name.trim() : ''
      const source = reason !== '' ? reason : fallback ?? (name !== '' ? name : null)
      if (source === null) return { full: null, line: t('error.noText') }
      const line = source.split('\n').map(part => part.trim()).find(part => part !== '') ?? source
      return { full: source, line }
    }

    /**
     * Turn one presentation snapshot into the summary row text.
     * @param {{ sheet: boolean, images: number, tiles?: number, durationSec: number, width: number, height: number }} meta - narrowed metadata.
     * @param {(key: string, params?: Record<string, unknown>) => string} t - localizer.
     * @returns {string} `12 frames · 00:10.0 · 1036×1280` or `6 tiles · 00:30.0 · 1280×720`.
     */
    function summaryFromPresentation(meta, t) {
      const count = meta.sheet ? meta.tiles : meta.images
      // Russian has no plural rules in a flat dictionary: a single count uses the
      // singular key, every other count the genitive-plural key (5+ is typical).
      const unit = meta.sheet
        ? t(count === 1 ? 'summary.tile' : 'summary.tiles')
        : t(count === 1 ? 'summary.frame' : 'summary.frames')
      // The call's own window, not the whole file: a tiled window or a point sample
      // would otherwise read identically for every call on the same video.
      const total = formatSeconds(meta.durationSec)
      let time = total
      if (meta.cropped === true && typeof meta.startSec === 'number') {
        time = formatSeconds(meta.startSec)
      } else if (typeof meta.startSec === 'number' && typeof meta.coveredEndSec === 'number') {
        const interval = typeof meta.intervalSec === 'number' ? meta.intervalSec : 0
        const coveredThrough = Math.min(meta.durationSec, meta.coveredEndSec + interval)
        // The Host already decided coverage: `remainingSec` is zero exactly when the
        // requested range is exhausted, so a full-range call keeps the plain duration
        // even if its last sample sits one interval before the end.
        const whole = meta.startSec <= 0 && (meta.remainingSec ?? 0) <= 0
        if (!whole) {
          time = t('summary.window', {
            from: formatSeconds(meta.startSec),
            to: formatSeconds(coveredThrough),
            total,
          })
        }
      }
      return `${String(count)} ${unit} · ${time} · ${String(meta.width)}×${String(meta.height)}`
    }

    /**
     * Read the settlement facts out of the recorded envelope text.
     * Results recorded before the Host persisted presentation facts (or by a
     * build that sent only `{ path }`) still carry the human-readable header, so
     * the card can show a summary instead of a bare "Done".
     * @param {unknown} content - settled result content blocks.
     * @param {(key: string, params?: Record<string, unknown>) => string} t - localizer.
     * @returns {string | null} `12 frames · 00:10.0 · 1036×1280`, or null.
     */
    function summaryFromText(content, t) {
      for (const text of textBlocks(content)) {
        for (const line of text.split('\n')) {
          const trimmed = line.trim()
          const sheet = /^One contact sheet with (\d+) tiles from a ([\d:.]+) video \((\d+)x(\d+)/u.exec(trimmed)
          const frames = /^(\d+) JPEG frames from a ([\d:.]+) video \((\d+)x(\d+)/u.exec(trimmed)
          const match = sheet ?? frames
          if (match === null) continue
          const count = Number(match[1])
          const unit = sheet !== null
            ? t(count === 1 ? 'summary.tile' : 'summary.tiles')
            : t(count === 1 ? 'summary.frame' : 'summary.frames')
          return `${String(count)} ${unit} · ${match[2]} · ${match[3]}×${match[4]}`
        }
      }
      return null
    }

    /**
     * Recover the coverage sentence of a result without presentation facts.
     * The envelope's line ends with model-facing continuation instructions after
     * an em dash; only the reader-facing half survives here.
     * @param {unknown} content - settled result content blocks.
     * @returns {string | null} the reader-facing coverage text, or null.
     */
    function coverageFromText(content) {
      for (const text of textBlocks(content)) {
        for (const raw of text.split('\n')) {
          const line = raw.trim()
          if (!COVERAGE_PREFIXES.some(prefix => line.startsWith(prefix))) continue
          const cut = line.indexOf(' — ')
          return cut === -1 ? line : line.slice(0, cut)
        }
      }
      return null
    }

    // ------------------------------------------------------------- model ---

    /**
     * Derive the card's display model from one Tool-call snapshot.
     * Pure and total: no hooks are read, so the caller may compute it before
     * deciding whether a body exists, and a missing argument view, metadata
     * object, or content array only ever shrinks the card.
     * @param {string} phase - `preparing`, `start`, or `result`.
     * @param {unknown} block - stage-specific Tool block.
     * @param {(key: string, params?: Record<string, unknown>) => string} t - localizer.
     * @returns {object} the display model consumed by the row.
     */
    function deriveModel(phase, block, t) {
      const snapshot = isRecord(block) ? block : {}
      const isResult = phase === 'result'
      const authoredPath = argumentsText(snapshot.args, 'file_path')
      const recorded = isResult ? recordedPath(snapshot.meta) : undefined
      const fullPath = authoredPath !== undefined && authoredPath !== '' ? authoredPath : recorded ?? null
      const fileName = fullPath === null ? null : baseName(fullPath)
      const base = {
        fullPath,
        fileLabel: fileName,
        status: t('status.running'),
        statusIsError: false,
        expandable: false,
        images: [],
        single: false,
        coverage: null,
        bodyText: null,
      }
      if (!isResult) return base

      const images = imagesFromContent(snapshot.content)
      const meta = presentation(snapshot.meta)
      if (snapshot.isError === true) {
        const error = errorDetails(snapshot, t)
        return {
          ...base,
          status: error.line,
          statusIsError: true,
          expandable: images.length > 0 || error.full !== null,
          images,
          single: images.length === 1,
          sheet: meta?.sheet === true,
          tiles: meta?.tiles,
          bodyText: error.full,
        }
      }
      const bodyText = images.length === 0 ? visibleText(snapshot.content) : null
      const summary = meta === null
        ? summaryFromText(snapshot.content, t) ?? t('status.done')
        : summaryFromPresentation(meta, t)
      return {
        ...base,
        status: summary,
        expandable: images.length > 0 || bodyText !== null,
        images,
        single: images.length === 1,
        sheet: meta?.sheet === true,
        tiles: meta?.tiles,
        coverage: meta === null ? coverageFromText(snapshot.content) : coverageText(meta, t),
        bodyText,
      }
    }

    // --------------------------------------------------------- component ---

    /**
     * One frame thumbnail: resolves the durable reference through the
     * Gateway-authorized loader, announces its state, opens the original in the
     * lightbox, and retries a failed load on click instead of becoming a dead
     * control. The button stays focusable in every state so assistive technology
     * can read `aria-busy` / the failed copy.
     * @param {object} props - frame reference, loader, position, sheet facts, and localizer.
     * @returns {object} the thumbnail button.
     */
    function FrameThumb(props) {
      const { attachment, width, height, index, total, single, sheet, tiles, loadImage, t, onOpen } = props
      const cached = () => {
        try {
          if (typeof loadImage === 'function' && typeof loadImage.peek === 'function') {
            const url = loadImage.peek(attachment)
            return typeof url === 'string' && url !== '' ? url : undefined
          }
        } catch {
          // A refused cache read is not an error: the asynchronous load is next.
        }
        return undefined
      }
      const [state, setState] = React.useState(() => {
        const url = cached()
        return url === undefined
          ? { status: 'loading', url: undefined, attempt: 0 }
          : { status: 'ready', url, attempt: 0 }
      })

      React.useEffect(() => {
        if (state.status !== 'loading') return undefined
        if (typeof loadImage !== 'function') {
          setState(current => ({ ...current, status: 'failed' }))
          return undefined
        }
        let cancelled = false
        Promise.resolve()
          .then(() => loadImage(attachment))
          .then((loaded) => {
            if (cancelled) return
            setState(current => typeof loaded === 'string' && loaded !== ''
              ? { ...current, status: 'ready', url: loaded }
              : { ...current, status: 'failed' })
          })
          .catch(() => {
            if (!cancelled) setState(current => ({ ...current, status: 'failed' }))
          })
        return () => {
          cancelled = true
        }
      }, [attachment, loadImage, state.status, state.attempt])

      const label = sheet ? t('image.sheetAlt', { tiles: tiles ?? total }) : t('image.alt', { index: index + 1, total })
      const stateLabel = state.status === 'loading'
        ? t('image.loading')
        : state.status === 'failed' ? t('image.failed') : null
      const ariaLabel = stateLabel === null ? label : `${label} — ${stateLabel}`
      const ratio = width !== undefined && height !== undefined && width > 0 && height > 0
        ? { aspectRatio: `${String(width)} / ${String(height)}` }
        : undefined

      const activate = () => {
        if (state.status === 'ready' && state.url !== undefined) {
          if (typeof onOpen === 'function') onOpen({ url: state.url, label })
          return
        }
        if (state.status === 'failed') {
          setState(current => ({ ...current, status: 'loading', attempt: current.attempt + 1 }))
        }
      }

      return h('button', {
        type: 'button',
        className: 'vf-thumb',
        'data-state': state.status,
        ...(single ? { 'data-single': 'true' } : {}),
        ...(ratio === undefined ? {} : { style: ratio }),
        'aria-label': ariaLabel,
        'aria-busy': state.status === 'loading' ? 'true' : undefined,
        title: ariaLabel,
        onClick: activate,
      }, state.status === 'ready' && state.url !== undefined
        ? h('img', { src: state.url, alt: label, loading: 'lazy', draggable: false })
        : h('span', { className: 'vf-image-loading' }, stateLabel))
    }

    /**
     * Render the image lightbox: a themed scrim, the frame at full size, and a
     * close control. The overlay is portalled to `document.body` so a transformed
     * conversation ancestor cannot trap the fixed layer; without a document the
     * tree renders in place instead of disappearing. `aria-modal` implies focus
     * containment, so Tab stays on the only focusable control (the close button),
     * and a backdrop click closes only when the press did not start on the frame.
     * @param {{ url: string, label: string }} preview - loaded image URL and its description.
     * @param {(key: string, params?: Record<string, unknown>) => string} t - localizer.
     * @param {Function} close - close handler.
     * @param {{ current: object | null }} closeRef - focus target for the close control.
     * @returns {object} the modal element or portal.
     */
    function previewModal(preview, t, close, closeRef) {
      const tree = h('div', {
        className: 'vf-backdrop',
        onClick: event => {
          if (event?.target !== event?.currentTarget) return
          close()
        },
      },
      h('div', {
        className: 'vf-modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': preview.label,
        onClick: event => event.stopPropagation(),
        onKeyDown: event => {
          if (event?.key !== 'Tab') return
          event.preventDefault()
          if (closeRef.current !== null && typeof closeRef.current.focus === 'function') closeRef.current.focus()
        },
      },
      h('img', { key: 'image', src: preview.url, alt: preview.label, draggable: false }),
      h('button', {
        key: 'close',
        ref: closeRef,
        type: 'button',
        className: 'vf-modal-close',
        'aria-label': t('action.close'),
        title: t('action.close'),
        onClick: close,
      }, '×')))
      const canPortal = typeof document !== 'undefined' && document.body != null
        && ReactDOM !== undefined && ReactDOM !== null && typeof ReactDOM.createPortal === 'function'
      return canPortal ? ReactDOM.createPortal(tree, document.body, 'video-frames-preview') : tree
    }

    /**
     * The `video_frames` card: a disclosure summary row and a lazy gallery body.
     * `useDisclosure` is read unconditionally first, before any derivation, so the
     * hook order is identical for every phase and every result shape.
     * @param {object} props - Tool view props for this call.
     * @returns {object} the card element.
     */
    function VideoFramesRow(props) {
      const { phase, block, useDisclosure, loadImage } = props
      const disclosure = useDisclosure()
      const [preview, setPreview] = React.useState(null)
      const closeRef = React.useRef(null)
      const t = typeof props.t === 'function' ? props.t : key => key

      // Lightbox lifecycle: Escape closes it (and is consumed so host Escape
      // handlers do not also fire), the page behind stops scrolling — including
      // the scrollbar-width compensation, so opening does not shift the layout —
      // and focus returns to the thumbnail when the modal unmounts.
      React.useEffect(() => {
        if (preview === null) return undefined
        const doc = typeof document === 'undefined' ? undefined : document
        const onKeyDown = event => {
          if (event?.key !== 'Escape') return
          if (typeof event.stopPropagation === 'function') event.stopPropagation()
          setPreview(null)
        }
        if (typeof doc?.addEventListener === 'function') doc.addEventListener('keydown', onKeyDown)
        const body = doc?.body
        const previousOverflow = body?.style?.overflow
        const previousPaddingRight = body?.style?.paddingRight
        if (body?.style !== undefined) {
          const view = typeof window === 'undefined' ? undefined : window
          const root = doc?.documentElement
          const scrollbar = view !== undefined && root !== undefined ? view.innerWidth - root.clientWidth : 0
          body.style.overflow = 'hidden'
          if (scrollbar > 0) body.style.paddingRight = `${String(scrollbar)}px`
        }
        const previousFocus = doc?.activeElement
        if (closeRef.current !== null && typeof closeRef.current.focus === 'function') closeRef.current.focus()
        return () => {
          if (typeof doc?.removeEventListener === 'function') doc.removeEventListener('keydown', onKeyDown)
          if (body?.style !== undefined) {
            body.style.overflow = previousOverflow ?? ''
            body.style.paddingRight = previousPaddingRight ?? ''
          }
          if (previousFocus !== null && typeof previousFocus?.focus === 'function') previousFocus.focus()
        }
      }, [preview])

      const model = deriveModel(phase, block, t)
      const open = model.expandable && disclosure.expanded === true
      const toggle = () => {
        if (model.expandable) disclosure.toggle()
      }

      const children = [
        h('style', { key: 'style' }, STYLES),
        h('div', {
          key: 'head',
          className: 'vf-head',
          ...(model.expandable
            ? {
                'data-expandable': 'true',
                role: 'button',
                tabIndex: 0,
                'aria-expanded': open,
                title: open ? t('action.collapse') : t('action.expand'),
                onClick: toggle,
                onKeyDown: (event) => {
                  if (event.key !== 'Enter' && event.key !== ' ') return
                  event.preventDefault()
                  toggle()
                },
              }
            : {}),
        }, [
          // Host Tool-row anatomy: a 16px leading slot holding the tool glyph
          // (chevron replaces it on hover), the title, the 2x2 caption dot, then
          // the truncating summary that fills the rest of the row.
          h('span', { key: 'leading', className: 'vf-leading' }, [
            h('span', { key: 'icon', className: 'vf-icon', 'aria-hidden': 'true' }, h('svg', {
              viewBox: '0 0 16 16',
              focusable: 'false',
            }, [
              h('rect', {
                key: 'frame',
                x: 1.6,
                y: 3.2,
                width: 12.8,
                height: 9.6,
                rx: 2,
                fill: 'none',
                stroke: 'currentColor',
                strokeWidth: 1.4,
              }),
              h('path', { key: 'play', d: 'M6.9 6.3v3.4l3-1.7z', fill: 'currentColor' }),
            ])),
            h('span', {
              key: 'chevron',
              className: 'vf-chevron',
              ...(open ? { 'data-open': 'true' } : {}),
              'aria-hidden': 'true',
            }, h('svg', {
              viewBox: '0 0 12 12',
              focusable: 'false',
            }, h('path', {
              d: 'M4.25 2.25 8 6l-3.75 3.75',
              fill: 'none',
              stroke: 'currentColor',
              strokeWidth: 1.6,
              strokeLinecap: 'round',
              strokeLinejoin: 'round',
            }))),
          ]),
          h('span', {
            key: 'title',
            className: 'vf-title',
            title: model.fullPath ?? undefined,
          }, model.fileLabel === null
            ? t('title')
            : [t('title'), ': ', h('span', { key: 'name', className: 'vf-title-name' }, model.fileLabel)]),
          h('span', { key: 'sep', className: 'vf-sep', 'aria-hidden': 'true' }),
          h('span', {
            key: 'summary',
            className: 'vf-summary',
            title: model.status,
            ...(model.statusIsError ? { 'data-error': 'true' } : {}),
          }, model.status),
        ]),
      ]

      if (open) {
        const body = []
        if (model.images.length > 0) {
          body.push(h('div', {
            key: 'gallery',
            className: 'vf-gallery',
            ...(model.single ? { 'data-single': 'true' } : {}),
          }, model.images.map((image, index) => h(FrameThumb, {
            key: image.attachment?.attachmentId ?? `frame-${String(index)}`,
            attachment: image.attachment,
            width: image.width,
            height: image.height,
            index,
            total: model.images.length,
            single: model.single,
            sheet: model.sheet,
            tiles: model.tiles,
            loadImage,
            t,
            onOpen: setPreview,
          }))))
        }
        // A failed call that still carried frames keeps its reason visible above
        // the gallery instead of hiding it behind rendered images.
        if (model.statusIsError && model.bodyText !== null) {
          body.push(h('div', { key: 'error', className: 'vf-error' }, model.bodyText))
        }
        if (model.coverage !== null) {
          body.push(h('div', { key: 'coverage', className: 'vf-coverage' }, model.coverage))
        }
        if (!model.statusIsError && model.images.length === 0 && model.bodyText !== null) {
          body.push(h('div', { key: 'text', className: 'vf-coverage' }, model.bodyText))
        }
        children.push(h('div', { key: 'body', className: 'vf-body' }, body))
      }

      if (preview !== null) children.push(previewModal(preview, t, () => setPreview(null), closeRef))

      return h('div', { className: 'vf-card', 'data-phase': phase }, children)
    }

    // ---------------------------------------------------------- registrant --

    return {
      inject: ['slots', 'locale'],
      /**
       * Register the card's copy and its keyed Tool view.
       * @param {object} ctx - Client root context.
       */
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { en, ru }), 'video-frames: dictionaries')
        // The official `read_image` row already declared `tool.call.images`; a
        // second declaration would throw at load, so this entry renders its own
        // gallery from the result's image blocks and declares no child slot.
        ctx.slots.inject('tool.call.toolview', () => ctx.slots.register({
          name: 'tool.call.toolview',
          key: 'video_frames',
          locale: NS,
        }, VideoFramesRow))
      },
    }
  },
})
