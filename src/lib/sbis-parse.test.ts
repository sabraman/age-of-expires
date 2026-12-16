import { describe, expect, test } from "bun:test"
import { zipSync } from "fflate"

import {
  decodeSbisXml,
  extractSbisXmlFromZip,
  matchWarehouseToPoint,
  normalizeGtin,
  parseSbisXml,
  sbisFlowHint,
  type SbisDoc,
} from "./sbis-parse"

// Кодировщик windows-1251 для кириллицы тестов (А-Я: C0-DF, а-я: E0-FF, Ё: A8, ё: B8).
function enc1251(text: string): Uint8Array {
  const bytes: number[] = []
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0
    if (code < 0x80) {
      bytes.push(code)
    } else if (code === 0x401) {
      bytes.push(0xa8)
    } else if (code === 0x451) {
      bytes.push(0xb8)
    } else if (code >= 0x410 && code <= 0x42f) {
      bytes.push(code - 0x410 + 0xc0)
    } else if (code >= 0x430 && code <= 0x44f) {
      bytes.push(code - 0x430 + 0xe0)
    } else {
      throw new Error(`enc1251: unsupported char ${char}`)
    }
  }
  return new Uint8Array(bytes)
}

const MOVEMENT_XML = `<?xml version="1.0" encoding="WINDOWS-1251" ?>
<Файл ВерсияФормата="3.01" Имя="ON_Movement_X" Формат="ВнутрПер">
  <Документ Время="12:01:15" Дата="12.11.2026" Номер="435" Примечание="перемещение на склад">
    <ТаблДок>
      <СтрТабл ЕдИзм="шт" Идентификатор="X6983272" Кол_во="1" Название="МРК ЭС VERS XL 10000 Чёрная Смородина" ПорНомер="1" Сумма="761.54" Цена="761.54"/>
      <СтрТабл ЕдИзм="шт" Идентификатор="X6939283" Кол_во="2" Название="МРК ЭС VERS XL 10000 Ледяной Виноград" ПорНомер="2" Сумма="1529.38" Цена="764.69"/>
    </ТаблДок>
    <Отправитель Название="Тестов Иван Иванович, ИП, точка продаж">
      <Склад Название="ул. Северная, д. 1"/>
    </Отправитель>
    <Получатель>
      <Склад Идентификатор="2549" Название="Южный пр-кт, д. 2"/>
    </Получатель>
  </Документ>
</Файл>`

// Порядок атрибутов в ТекстИнф/ИнфПолФХЖ2 намеренно перемешан — парсер не должен зависеть от него.
const UPD_OUTBOUND_XML = `<?xml version="1.0" encoding="WINDOWS-1251" ?>
<Файл ИдФайл="ON_NSCHFDOPPR_xxx_00.xml">
  <Документ ДатаИнфПр="12.11.2026" КНД="1115131" Функция="СЧФДОП">
    <СвСчФакт ДатаДок="12.11.2026" НомерДок="2140">
      <СвПрод><ИдСв><СвИП ИННФЛ="000000000001"/></ИдСв></СвПрод>
      <СвПокуп><ИдСв><СвИП ИННФЛ="000000000002"/></ИдСв></СвПокуп>
      <ИнфПолФХЖ1>
        <ТекстИнф Идентиф="СкладНаименование" Значен="ул. Северная, д. 1"/>
        <ТекстИнф Значен="в магазин" Идентиф="Примечание"/>
      </ИнфПолФХЖ1>
    </СвСчФакт>
    <ТаблСчФакт>
      <СведТов КолТов="8" НаимТов="Картридж VAPORESSO XROS 0.8 ohm, 2 мл" НомСтр="1">
        <ДопСведТов АртикулТов="j00036000" КодТов="X8075702" ПрТовРаб="1"/>
        <ИнфПолФХЖ2 Идентиф="GTIN" Значен="06943498628070"/>
      </СведТов>
      <СведТов КолТов="2" НаимТов="Картридж VooPoo Vmate 1.0 ohm 3 мл (Top Fill)" НомСтр="2">
        <ДопСведТов КодТов="X6564726" ПрТовРаб="1"/>
        <ИнфПолФХЖ2 Значен="06941291559775" Идентиф="GTIN"/>
      </СведТов>
    </ТаблСчФакт>
    <Подписант Должн="Индивидуальный предприниматель" СпосПодтПолном="1">
      <ФИО Имя="ИВАН" Отчество="ИВАНОВИЧ" Фамилия="ТЕСТОВ"/>
    </Подписант>
  </Документ>
</Файл>`

const UPD_INBOUND_XML = `<?xml version="1.0" encoding="WINDOWS-1251" ?>
<Файл ИдФайл="ON_NSCHFDOPPR_yyy_00.xml">
  <Документ ДатаИнфПр="13.11.2026" КНД="1115131" Функция="СЧФДОП">
    <СвСчФакт ДатаДок="13.11.2026" НомерДок="107171">
      <СвПрод><ИдСв><СвЮЛУ ИННЮЛ="0000000003"/></ИдСв></СвПрод>
      <СвПокуп><ИдСв><СвИП ИННФЛ="000000000001"/></ИдСв></СвПокуп>
      <ИнфПолФХЖ1>
        <ТекстИнф Значен="Южный пр-кт, д. 2" Идентиф="СкладНаименование"/>
      </ИнфПолФХЖ1>
    </СвСчФакт>
    <ТаблСчФакт>
      <СведТов КолТов="12" НаимТов="Зажигалка, Пример" НомСтр="1">
        <ДопСведТов КодТов="X5865153" ПрТовРаб="1"/>
        <ИнфПолФХЖ2 Значен="6941426300036" Идентиф="GTIN"/>
      </СведТов>
      <СведТов КолТов="1" НаимТов="Конфеты с малиной Сувенирные" НомСтр="2">
        <ДопСведТов КодТов="X039579543" ПрТовРаб="1"/>
        <ИнфПолФХЖ2 Значен="X039579543" Идентиф="КодПокупателя"/>
      </СведТов>
    </ТаблСчФакт>
    <СвПродПер>
      <СвПер ДатаПер="13.11.2026" СодОпер="Товары переданы"/>
    </СвПродПер>
  </Документ>
</Файл>`

describe("sbis — перемещение", () => {
  test("шапка, склады и строки", () => {
    const doc = parseSbisXml(MOVEMENT_XML)
    expect(doc.kind).toBe("movement")
    expect(doc.number).toBe("435")
    expect(doc.date).toBe("12.11.2026")
    expect(doc.note).toBe("перемещение на склад")
    expect(doc.fromWarehouse).toBe("ул. Северная, д. 1")
    expect(doc.toWarehouse).toBe("Южный пр-кт, д. 2")
    expect(doc.lines).toHaveLength(2)
    expect(doc.lines[0]).toEqual({ nameRaw: "МРК ЭС VERS XL 10000 Чёрная Смородина", code: "X6983272", qty: 1 })
    expect(doc.lines[1]).toEqual({ nameRaw: "МРК ЭС VERS XL 10000 Ледяной Виноград", code: "X6939283", qty: 2 })
  })

  test("windows-1251 декодируется", () => {
    const bytes = enc1251(MOVEMENT_XML)
    const text = decodeSbisXml(bytes)
    expect(text).toContain("Чёрная Смородина")
    const doc = parseSbisXml(text)
    expect(doc.lines[0]?.nameRaw).toBe("МРК ЭС VERS XL 10000 Чёрная Смородина")
    expect(doc.fromWarehouse).toBe("ул. Северная, д. 1")
  })
})

describe("sbis — УПД отгрузка", () => {
  test("GTIN нормализуется к 13 знакам, коды и склад читаются", () => {
    const doc = parseSbisXml(UPD_OUTBOUND_XML)
    expect(doc.kind).toBe("upd")
    expect(doc.number).toBe("2140")
    expect(doc.date).toBe("12.11.2026")
    expect(doc.note).toBe("в магазин")
    expect(doc.warehouse).toBe("ул. Северная, д. 1")
    expect(doc.sellerInn).toBe("000000000001")
    expect(doc.buyerInn).toBe("000000000002")
    expect(doc.signed).toBe(true)
    expect(doc.lines).toHaveLength(2)
    // 06943498628070 → GTIN-14 с ведущим нулём → EAN-13
    expect(doc.lines[0]?.barcode).toBe("6943498628070")
    expect(doc.lines[0]?.code).toBe("X8075702")
    expect(doc.lines[1]?.barcode).toBe("6941291559775")
  })
})

describe("sbis — УПД поступление", () => {
  test("строки без GTIN: только внутренний код, signed=false", () => {
    const doc = parseSbisXml(UPD_INBOUND_XML)
    expect(doc.kind).toBe("upd")
    expect(doc.number).toBe("107171")
    expect(doc.signed).toBe(false)
    expect(doc.warehouse).toBe("Южный пр-кт, д. 2")
    expect(doc.lines).toHaveLength(2)
    expect(doc.lines[0]?.barcode).toBe("6941426300036")
    expect(doc.lines[1]?.barcode).toBeUndefined()
    expect(doc.lines[1]?.code).toBe("X039579543")
  })
})

describe("sbis — flowHint", () => {
  const shipDoc = { kind: "movement", signed: false } as SbisDoc
  const signedUpd = { kind: "upd", signed: true } as SbisDoc
  const unsignedUpd = { kind: "upd", signed: false } as SbisDoc

  test("имя ZIP от СБИС — главный сигнал", () => {
    expect(sbisFlowHint("Поступления Пример, ООО - Тестов Иван Иванович, ИП №107171.zip", signedUpd)).toBe("receive")
    expect(sbisFlowHint("Реализации 'в магазин' Тестов Д. - Тестов К. №2140.zip", unsignedUpd)).toBe("ship")
    expect(sbisFlowHint("Перемещения - Тестов Иван Иванович, ИП №435.zip", shipDoc)).toBe("ship")
  })

  test("голый XML: перемещение — ship, УПД — по подписи", () => {
    expect(sbisFlowHint("ON_Movement_x.xml", shipDoc)).toBe("ship")
    expect(sbisFlowHint("ON_NSCHFDOPPR_x.xml", signedUpd)).toBe("ship")
    expect(sbisFlowHint("ON_NSCHFDOPPR_x.xml", unsignedUpd)).toBe("receive")
  })
})

describe("sbis — zip", () => {
  test("выбирается корневой ON_*.xml, мусор игнорируется", () => {
    const zipped = zipSync({
      "ON_Movement_1.xml": enc1251(MOVEMENT_XML),
      "Дополнительно/DP_IZVPOL_x.xml": enc1251("<Файл/>"),
      "PDF/ON_Movement_1.pdf": new Uint8Array([0x25, 0x50, 0x44, 0x46]),
      "ON_Movement_1_SIG_x.sig": new Uint8Array([1, 2, 3]),
    })
    const { name, text } = extractSbisXmlFromZip(zipped)
    expect(name).toBe("ON_Movement_1.xml")
    expect(parseSbisXml(text).number).toBe("435")
  })

  test("без ON_*.xml — понятная ошибка", () => {
    const zipped = zipSync({ "doc.pdf": new Uint8Array([1]) })
    expect(() => extractSbisXmlFromZip(zipped)).toThrow("ON_*.xml")
  })
})

describe("sbis — normalizeGtin + matchWarehouseToPoint", () => {
  test("GTIN-14 → EAN-13, остальное как есть", () => {
    expect(normalizeGtin("06943498628070")).toBe("6943498628070")
    expect(normalizeGtin("6941426300036")).toBe("6941426300036")
    expect(normalizeGtin("  123  ")).toBe("123")
  })

  test("склад сопоставляется точке", () => {
    const points = [
      { _id: "p1", name: "ул. Северная, д. 1" },
      { _id: "p2", name: "Южный пр-кт, д. 2" },
    ]
    expect(matchWarehouseToPoint("ул. Северная, д. 1", points)).toBe("p1")
    expect(matchWarehouseToPoint("Северная", points)).toBe("p1")
    expect(matchWarehouseToPoint("Неизвестный склад", points)).toBeNull()
  })
})
