import { POSTUP_ZIP } from "./e2e-fixtures"

const output = "data/" + POSTUP_ZIP.name
await Bun.write(output, POSTUP_ZIP.buffer)
console.log(output)
