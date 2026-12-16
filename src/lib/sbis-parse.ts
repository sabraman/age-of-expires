// Парсер ЭДО-документов СБИС (ZIP → ON_*.xml в windows-1251).
//
// Поддерживаются три типа выгрузок:
//   - Перемещение (ON_Movement, Формат="ВнутрПер"): СтрТабл — Название,
//     Идентификатор (внутренний X-код), Кол_во. Штрихкодов нет.
//     Склады: Отправитель/Склад и Получатель/Склад.
//   - Реализация / Поступление (ON_NSCHFDOPPR, УПД СЧФДОП): СведТов —
//     НаимТов, КолТов, ДопСведТов.КодТов, GTIN в ИнфПолФХЖ2
//     (в поступлениях GTIN бывает не у всех строк).
//     Склад — ТекстИнф "СкладНаименование" (одна сторона: откуда при
//     отгрузке, куда при поступлении).
//
// Разбор — толерантными регексами по тегам (порядок атрибутов не важен),
// без XML-зависимостей: работает и в браузере, и в `bun test`.
// Сроки годности в документах отсутствуют — они подбираются из партий.

import { unzipSync } from "fflate"

import { normalizeWaybillName } from "./waybill-match"
import { parseWaybillQtyDetailed } from "./waybill-parse"

export interface SbisLine {
  nameRaw: string
  /** Внутренний код СБИС (Идентификатор / КодТов вида X...). */
  code?: string
  /** GTIN из документа, нормализованный к 8/12/13 знакам. */
  barcode?: string
  qty: number
  /** Кол-во в ячейке было мусором и заменено на 1 — подтвердить вручную. */
  qtyUncertain?: boolean
}

export type SbisDocKind = "movement" | "upd"

export interface SbisDoc {
  kind: SbisDocKind
  /** Номер документа: Номер (перемещение) / НомерДок (УПД). */
  number: string
  /** Дата документа строкой как в файле (dd.mm.yyyy). */
  date: string
  note?: string
  /** Склады перемещения (ВнутрПер): отправитель и получатель. */
  fromWarehouse?: string
  toWarehouse?: string
  /**
   * Склад из УПД (ТекстИнф "СкладНаименование"): одна сторона.
   * У отгрузки это источник, у поступления — приёмник; направление
   * см. flowHint из parseSbisFile.
   */
  warehouse?: string
  sellerInn?: string
  buyerInn?: string
  /** В УПД есть блок Подписант (документ из нашего исходящего). */
  signed: boolean
  lines: SbisLine[]
}

/** Куда вести документ дальше: отправка (ship) или приёмка (receive). */
export type SbisFlowHint = "ship" | "receive"

// ------------------------------------------------------------------ low level

/** Атрибуты одного тега; порядок и регистр значений не важны. */
function parseAttrs(tag: string): Record<string, string> {
  const attrs: Record<string, string> = {}
  const re = /([^\s=/>]+)\s*=\s*"([^"]*)"/g
  let m: RegExpExecArray | null
  while ((m = re.exec(tag)) !== null) {
    attrs[m[1]] = m[2]
  }
  return attrs
}

/** Все вхождения тега (открывающие и самозакрытые): `<Имя ...>`. */
function findTags(xml: string, name: string): Record<string, string>[] {
  // NB: \b после кириллицы не срабатывает (кириллица — не word-char для \b),
  // поэтому граница тега — явный lookahead.
  const out: Record<string, string>[] = []
  const re = new RegExp(`<${name}(?=[\\s/>])((?:"[^"]*"|[^">])*)>`, "g")
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    out.push(parseAttrs(m[1]))
  }
  return out
}

/** Внутреннее содержимое блочного тега `<Имя ...>...</Имя>` (первое вхождение). */
function blockInner(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}(?=[\\s/>])[^>]*>([\\s\\S]*?)<\\/${name}\\s*>`).exec(xml)
  return m ? m[1] : null
}

/** Все блоки `<Имя ...>...</Имя>` с атрибутами открытия и содержимым. */
function findBlocks(xml: string, name: string): { attrs: Record<string, string>; inner: string }[] {
  const out: { attrs: Record<string, string>; inner: string }[] = []
  const re = new RegExp(`<${name}(?=[\\s/>])((?:"[^"]*"|[^">])*)>([\\s\\S]*?)<\\/${name}\\s*>`, "g")
  let m: RegExpExecArray | null
  while ((m = re.exec(xml)) !== null) {
    out.push({ attrs: parseAttrs(m[1]), inner: m[2] })
  }
  return out
}

/** GTIN-14 с ведущим нулём → EAN-13; пробелы по краям убрать. */
export function normalizeGtin(raw: string): string {
  const digits = raw.trim().replace(/\s+/g, "")
  if (/^0\d{13}$/.test(digits)) return digits.slice(1)
  return digits
}

function innOf(block: string | null): string | undefined {
  if (!block) return undefined
  const m = /(?:ИННЮЛ|ИННФЛ)="([^"]*)"/.exec(block)
  const inn = m?.[1]?.trim()
  return inn ? inn : undefined
}

function warehouseOf(docXml: string, side: "Отправитель" | "Получатель"): string | undefined {
  const sideBlock = blockInner(docXml, side)
  if (!sideBlock) return undefined
  for (const tag of findTags(sideBlock, "Склад")) {
    const name = (tag["Название"] ?? "").trim()
    if (name) return name
  }
  return undefined
}

function textInfoMap(xml: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const tag of findTags(xml, "ТекстИнф")) {
    const key = tag["Идентиф"] ?? ""
    const value = tag["Значен"] ?? ""
    if (key && !(key === "Документ.СсылкаНаВложение" || key === "LastChanged")) {
      map.set(key, value)
    }
  }
  return map
}

// ------------------------------------------------------------------ decoding

const WIN1251 = /windows-?1251|cp-?1251|ansi/i

/**
 * Таблица windows-1251 для байтов 0x80–0xFF (0x00–0x7F совпадают с ASCII).
 * Своя, а не TextDecoder: в части рантаймов (bun) ярлык windows-1251
 * не поддерживается, а здесь нужна детерминированная работа везде.
 */
const WIN1251_EXTRA: Record<number, number> = {
  0x80: 0x402, 0x81: 0x403, 0x82: 0x201a, 0x83: 0x453, 0x84: 0x201e,
  0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x2c6, 0x89: 0x2030,
  0x8a: 0x409, 0x8b: 0x2039, 0x8c: 0x40a, 0x8d: 0x40c, 0x8e: 0x40b,
  0x8f: 0x40f, 0x90: 0x452, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c,
  0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014, 0x98: 0xfffd,
  0x99: 0x2122, 0x9a: 0x459, 0x9b: 0x203a, 0x9c: 0x45a, 0x9d: 0x45c,
  0x9e: 0x45b, 0x9f: 0x45f, 0xa0: 0xa0, 0xa1: 0x40e, 0xa2: 0x45e,
  0xa3: 0x408, 0xa4: 0xa4, 0xa5: 0x490, 0xa6: 0xa6, 0xa7: 0xa7,
  0xa8: 0x401, 0xa9: 0xa9, 0xaa: 0x404, 0xab: 0xab, 0xac: 0xac,
  0xad: 0xad, 0xae: 0xae, 0xaf: 0x407, 0xb0: 0xb0, 0xb1: 0xb1,
  0xb2: 0x406, 0xb3: 0x456, 0xb4: 0x491, 0xb5: 0xb5, 0xb6: 0xb6,
  0xb7: 0xb7, 0xb8: 0x451, 0xb9: 0x2116, 0xba: 0x454, 0xbb: 0xbb,
  0xbc: 0x458, 0xbd: 0x405, 0xbe: 0x455, 0xbf: 0x457,
}

function decodeWin1251(bytes: Uint8Array): string {
  let out = ""
  for (const byte of bytes) {
    if (byte < 0x80) {
      out += String.fromCharCode(byte)
    } else if (byte >= 0xc0) {
      // А-Я (C0-DF) → U+0410+, а-я (E0-FF) → U+0430+
      out += String.fromCharCode(byte < 0xe0 ? byte - 0xc0 + 0x410 : byte - 0xe0 + 0x430)
    } else {
      out += String.fromCharCode(WIN1251_EXTRA[byte] ?? 0xfffd)
    }
  }
  return out
}

/** Декодирует байты XML: кодировка берётся из `<?xml encoding=...?>`, по умолчанию UTF-8. */
export function decodeSbisXml(bytes: Uint8Array): string {
  let head = ""
  const limit = Math.min(bytes.length, 300)
  for (let i = 0; i < limit; i++) {
    const byte = bytes[i]
    if (byte !== undefined && byte < 0x80) head += String.fromCharCode(byte)
  }
  const declared = /encoding\s*=\s*["']([^"']+)["']/i.exec(head)?.[1] ?? ""
  if (WIN1251.test(declared)) return decodeWin1251(bytes)
  return new TextDecoder("utf-8").decode(bytes)
}

// ------------------------------------------------------------------ documents

function parseMovement(docAttrs: Record<string, string>, docInner: string): SbisDoc {
  const lines: SbisLine[] = []
  for (const tag of findTags(docInner, "СтрТабл")) {
    const nameRaw = (tag["Название"] ?? "").trim()
    if (!nameRaw) continue
    const { qty, uncertain } = parseWaybillQtyDetailed(tag["Кол_во"])
    const line: SbisLine = { nameRaw, qty }
    const code = (tag["Идентификатор"] ?? "").trim()
    if (code) line.code = code
    if (uncertain) line.qtyUncertain = true
    lines.push(line)
  }
  const info = textInfoMap(docInner)
  const doc: SbisDoc = {
    kind: "movement",
    number: (docAttrs["Номер"] ?? "").trim(),
    date: (docAttrs["Дата"] ?? "").trim(),
    signed: false,
    lines,
  }
  const note = (docAttrs["Примечание"] ?? info.get("Примечание") ?? info.get("ИнфПередТабл") ?? "").trim()
  if (note) doc.note = note
  const from = warehouseOf(docInner, "Отправитель")
  if (from) doc.fromWarehouse = from
  const to = warehouseOf(docInner, "Получатель")
  if (to) doc.toWarehouse = to
  return doc
}

function parseUpd(docInner: string): SbisDoc {
  const sv = findTags(docInner, "СвСчФакт")[0] ?? {}
  const sellerBlock = blockInner(docInner, "СвПрод")
  const buyerBlock = blockInner(docInner, "СвПокуп")
  const sellerInn = innOf(sellerBlock)
  const buyerInn = innOf(buyerBlock)
  const info = textInfoMap(docInner)
  const warehouse = (info.get("СкладНаименование") ?? "").trim()

  const lines: SbisLine[] = []
  for (const block of findBlocks(docInner, "СведТов")) {
    const nameRaw = (block.attrs["НаимТов"] ?? "").trim()
    if (!nameRaw) continue
    const { qty, uncertain } = parseWaybillQtyDetailed(block.attrs["КолТов"])
    const line: SbisLine = { nameRaw, qty }
    const code =
      /(?:КодТов)="([^"]*)"/.exec(block.inner)?.[1]?.trim() ||
      findTags(block.inner, "ИнфПолФХЖ2").find((t) => t["Идентиф"] === "КодПокупателя")?.["Значен"]?.trim()
    if (code) line.code = code
    const gtin = findTags(block.inner, "ИнфПолФХЖ2").find((t) => t["Идентиф"] === "GTIN")?.["Значен"]?.trim()
    if (gtin) line.barcode = normalizeGtin(gtin)
    if (uncertain) line.qtyUncertain = true
    lines.push(line)
  }

  const doc: SbisDoc = {
    kind: "upd",
    number: (sv["НомерДок"] ?? "").trim(),
    date: (sv["ДатаДок"] ?? "").trim(),
    signed: /<Подписант(?=[\s/>])/.test(docInner),
    lines,
  }
  const note = (info.get("Примечание") ?? info.get("ИнфПередТабл") ?? "").trim()
  if (note) doc.note = note
  if (sellerInn) doc.sellerInn = sellerInn
  if (buyerInn) doc.buyerInn = buyerInn
  // У отгрузки СкладНаименование — источник, у поступления — приёмник;
  // направление определяет вызывающий код (flowHint), здесь только факт.
  if (warehouse) doc.warehouse = warehouse
  return doc
}

/** Разбирает текст ON_*.xml: перемещение (ВнутрПер) или УПД (НСЧФДОППР). */
export function parseSbisXml(xml: string): SbisDoc {
  const fileTag = /<Файл(?=[\s/>])((?:"[^"]*"|[^">])*)>/.exec(xml)?.[1] ?? ""
  const fileAttrs = parseAttrs(fileTag)
  const format = fileAttrs["Формат"] ?? ""
  const fileId = fileAttrs["ИдФайл"] ?? fileAttrs["Имя"] ?? ""
  const isMovement = format === "ВнутрПер" || /<СтрТабл(?=[\s/>])/.test(xml)
  const isUpd = /ON_NSCHFDOPPR/i.test(fileId) || /КНД="1115131"/.test(xml)

  if (isMovement) {
    const docBlock = findBlocks(xml, "Документ")[0]
    if (!docBlock) throw new Error("В XML перемещения нет блока <Документ>")
    return parseMovement(docBlock.attrs, docBlock.inner)
  }
  if (isUpd) {
    const docBlock = findBlocks(xml, "Документ")[0]
    if (!docBlock) throw new Error("В XML УПД нет блока <Документ>")
    return parseUpd(docBlock.inner)
  }
  throw new Error("Неизвестный формат ЭДО: нет признаков перемещения или УПД")
}

// ------------------------------------------------------------------ zip

/** Имя файла внутри ZIP: берём последний сегмент пути. */
function zipBasename(path: string): string {
  return path.split("/").pop() ?? path
}

/**
 * Достаёт корневой ON_*.xml из ZIP выгрузки СБИС.
 * Игнорирует PDF, SIG и `Дополнительно/*.xml` (служебные извещения).
 */
export function extractSbisXmlFromZip(bytes: Uint8Array): { name: string; text: string } {
  let entries: Record<string, Uint8Array>
  try {
    entries = unzipSync(bytes)
  } catch {
    throw new Error("Не удалось распаковать ZIP")
  }
  const candidates = Object.keys(entries)
    .filter((path) => /^ON_.*\.xml$/i.test(zipBasename(path)))
    .sort((a, b) => a.length - b.length || (a < b ? -1 : 1))
  const picked = candidates[0]
  const data = picked ? entries[picked] : undefined
  if (!picked || !data) {
    throw new Error("В ZIP не найден XML накладной (ON_*.xml)")
  }
  return { name: zipBasename(picked), text: decodeSbisXml(data) }
}

/**
 * Направление по умолчанию. ZIP от СБИС называется по workflow
 * («Реализации …», «Поступления …», «Перемещения …») — это главный сигнал.
 * Для голого ON_*.xml: перемещение всегда отправка; у УПД подписанный нами
 * документ — отгрузка, неподписанный входящий — поступление.
 * В диалоге направление можно переключить вручную.
 */
export function sbisFlowHint(fileName: string, doc: SbisDoc): SbisFlowHint {
  const lower = fileName.toLowerCase()
  if (/поступлен/.test(lower)) return "receive"
  if (/реализац/.test(lower) || /перемещ/.test(lower)) return "ship"
  if (doc.kind === "movement") return "ship"
  return doc.signed ? "ship" : "receive"
}

/** Точка входа для диалога: .zip распаковывается, .xml декодируется, дальше — parseSbisXml. */
export async function parseSbisFile(file: File): Promise<{ doc: SbisDoc; xmlName: string; flow: SbisFlowHint }> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (/\.zip$/i.test(file.name)) {
    const { name, text } = extractSbisXmlFromZip(bytes)
    const doc = parseSbisXml(text)
    return { doc, xmlName: name, flow: sbisFlowHint(file.name, doc) }
  }
  if (/\.xml$/i.test(file.name)) {
    const doc = parseSbisXml(decodeSbisXml(bytes))
    return { doc, xmlName: file.name, flow: sbisFlowHint(file.name, doc) }
  }
  throw new Error("Поддерживаются .zip и .xml выгрузки СБИС")
}

// ------------------------------------------------------------------ warehouses

/**
 * Сопоставление склада из документа точке из списка: сначала точное совпадение
 * по нормализованному имени, затем по вложенности токенов («Северная» ⊂
 * «ул. Северная, д. 1»). Пунктуация токенов игнорируется.
 */
function wordTokens(value: string): Set<string> {
  const tokens = new Set<string>()
  for (const raw of normalizeWaybillName(value).split(" ").filter(Boolean)) {
    const clean = raw.replace(/[^\p{L}\p{N}]+/gu, "")
    if (clean) tokens.add(clean)
  }
  return tokens
}

export function matchWarehouseToPoint(
  warehouse: string,
  points: { _id: string; name: string }[],
): string | null {
  const target = normalizeWaybillName(warehouse)
  if (!target) return null
  const exact = points.find((p) => normalizeWaybillName(p.name) === target)
  if (exact) return exact._id
  const targetTokens = wordTokens(warehouse)
  if (targetTokens.size === 0) return null
  for (const point of points) {
    const tokens = wordTokens(point.name)
    if (tokens.size === 0) continue
    const [small, big] = tokens.size <= targetTokens.size ? [tokens, targetTokens] : [targetTokens, tokens]
    let subset = true
    for (const token of small) {
      if (!big.has(token)) {
        subset = false
        break
      }
    }
    if (subset) return point._id
  }
  return null
}
