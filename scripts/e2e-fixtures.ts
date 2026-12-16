import { zipSync } from "fflate"

export const SOURCE = "E2E Север"
export const DESTINATION = "E2E Юг"

function archive(name: string, xml: string) {
  const bytes = zipSync({ "ON_Demo.xml": new TextEncoder().encode(xml) })
  return { name: name + ".zip", mimeType: "application/zip", buffer: Buffer.from(bytes) }
}

function product(i: number) {
  return `Демо чай сорт ${1000 + i}`
}

function invoice(outgoing: boolean) {
  const rows = Array.from({ length: outgoing ? 13 : 7 }, (_, i) =>
    `<СведТов НаимТов="${product(i)}" КолТов="8">
      <ДопСведТов КодТов="X${1000 + i}"/>
      <ИнфПолФХЖ2 Идентиф="GTIN" Значен="020000000${10000 + i}"/>
    </СведТов>`).join("")
  return archive(outgoing ? "Реализации" : "Поступления",
    `<Файл ИдФайл="ON_NSCHFDOPPR_demo"><Документ>
      <СвСчФакт ДатаДок="01.01.2026" НомерДок="${outgoing ? 2140 : 107171}">
        <ТекстИнф Идентиф="СкладНаименование" Значен="${SOURCE}"/>
      </СвСчФакт>
      <ТаблСчФакт>${rows}</ТаблСчФакт>${outgoing ? "<Подписант/>" : ""}
    </Документ></Файл>`)
}

export const REALIZ_ZIP = invoice(true)
export const POSTUP_ZIP = invoice(false)
export const MOVEMENT_ZIP = archive("Перемещения",
  `<Файл Формат="ВнутрПер"><Документ Дата="01.01.2026" Номер="435">
    <Отправитель><Склад Название="${SOURCE}"/></Отправитель>
    <Получатель><Склад Название="${DESTINATION}"/></Получатель>
    <ТаблДок>${Array.from({ length: 79 }, (_, i) =>
      `<СтрТабл Название="${product(i)}" Идентификатор="X${1000 + i}" Кол_во="4"/>`).join("")}</ТаблДок>
  </Документ></Файл>`)
