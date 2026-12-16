import { expect, test } from "bun:test"
import { DESTINATION, MOVEMENT_ZIP, POSTUP_ZIP, REALIZ_ZIP, SOURCE } from "../scripts/e2e-fixtures"
import { parseSbisFile } from "../src/lib/sbis-parse"

test("synthetic waybills reproduce receipt, transfer and unmatched rows", async () => {
  const [receipt, transfer, sale] = await Promise.all(
    [POSTUP_ZIP, MOVEMENT_ZIP, REALIZ_ZIP].map(({ name, buffer }) =>
      parseSbisFile(new File([new Uint8Array(buffer)], name))),
  )
  expect(receipt.flow).toBe("receive")
  expect(receipt.doc.lines).toHaveLength(7)
  expect(transfer.doc.fromWarehouse).toBe(SOURCE)
  expect(transfer.doc.toWarehouse).toBe(DESTINATION)
  expect(transfer.doc.lines).toHaveLength(79)
  expect(sale.flow).toBe("ship")
  expect(sale.doc.lines[0].barcode).toBe("2000000010000")
  expect(sale.doc.lines.map(line => line.code)).toEqual(transfer.doc.lines.slice(0, 13).map(line => line.code))
})
