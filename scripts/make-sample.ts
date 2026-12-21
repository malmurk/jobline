// Writes the messy spreadsheet that ships with the demo, as XLSX and CSV, and the answers the tests use.
import { mkdirSync, writeFileSync } from "node:fs";
import { stringifyCsv } from "./csv";
import writeXlsxFile, { type Row } from "write-excel-file/node";

const header = ["Job no", "Client", "Contact", "E-mail", "Phone", "What", "Status", "Date in", "Due", "Price (net)", "Paid", "Notes"];
type Cells = (string | number | null)[];
const rows: Cells[] = [
  ["A-101", "Tamsey Bakery Ltd", "Greta Holt", "greta@tamsey.example", "555 0121", "Shop front fascia", "Approved", "03/02/2026", "20/03/2026", "1.200,50", "600", "Red to match the awning"],
  ["A-102", "Tamsey Bakry", "Greta Holt", "", "", "Menu boards", "ready", "5 Feb 2026", "28.02.2026", "240", "", ""],
  ["A-103", "TAMSEY BAKERY", "", "", "555 0121", "Window graphics", "InProduction/deposit paid", "2026-02-11", "13/03/2026", "1,150.00", "690", ""],
  [null, null, null, null, null, null, null, null, null, null, null, null],
  ["A-104", "Orrinford Dental", "Nils Crane", "nils@orrinford.example", "555 0134", "Wayfinding signs", "Quoted", "14/02/26", "30/03/2026", "€ 980", "", "Wants two versions"],
  ["A-105", "Orrinford Dentl", "Nils Crane", "", "", "Door plate", "approvedpaid", "Feb 16, 2026", "10/03/2026", "85,00", "yes", ""],
  ["A-106", "Quillhaven Garage", "Hugo Farrow", "hugo@quillhaven.example", "555 0140", "Van livery x3", "In progress", "18/02/2026", "31/02/2026", "3.450,00", "1.000", "Second van comes in April"],
  ["A-107", "Marrowdale Gym", "Ines Doyle", "ines at marrowdale", "555 0152", "Event banners", "Done", "19/02/2026", "26/02/2026", "410.25", "492.30", ""],
  ["A-108", "Fennick Florist", "Orla Keane", "orla@fennick.example", "", "Projecting sign", "enquiry", "21/02/2026", "", "TBC", "", "Call back on Monday"],
  ["A-109", "Aldermoor Brewery", "Leif Ekman", "leif@aldermoor.example", "555 0177", "Tap room signs", "CLOSED", "02/01/2026", "20/01/2026", "2 300,00", "full", ""],
  [null, "", null, null, null, "  ", null, null, null, null, null, null],
  ["A-110", "Aldermoor Brewery", "Leif Ekman", "", "", "Car park sign", "banana", "24/02/2026", "24/03/2026", "175", "", ""],
  ["A-111", "", "Mina Ashby", "mina@example.com", "", "Hoarding panels", "Quoted", "25/02/2026", "15/04/2026", "5.600,00", "", "Which company was this?"],
  ["A-112", "Withycombe Nursery", "Pavel Imber", "pavel@withycombe.example", "555 0190", "=HYPERLINK(\"http://example.com\",\"Gate sign\")", "Approved", "26/02/2026", "27/03/2026", "330", "", "Text that looks like a formula"],
  ["A-104", "Orrinford Dental", "Nils Crane", "nils@orrinford.example", "555 0134", "Wayfinding signs", "Quoted", "14/02/26", "30/03/2026", "€ 980", "", "Wants two versions"],
  ["A-113", "Unit 4 Studios", "Edda Brandt", "edda@unit4.example", "", "Frosted film", "Ready", 46080, "18/03/2026", 512.4, 0, ""],
  ["A-114", "Unit 5 Studios", "Jory Lorne", "jory@unit5.example", "", "Frosted film", "Ready", "27/02/2026", "18/03/2026", "498", "", ""],
];

/** What a person would type into the marked cells. Row numbers are those of the spreadsheet. */
const answers = {
  fixes: {
    "9": { due: "28/03/2026" },
    "10": { email: "ines@marrowdale.example" },
    "11": { price: "" },
    "14": { stage: "Approved" },
  },
  skip: [15, 17],
  customerChoices: { "Tamsey Bakry": "merge", "Orrinford Dentl": "merge" },
};

const title: Cells = ["JOBS 2026 (copy of copy, final)"];
mkdirSync("samples", { recursive: true });
writeFileSync("samples/workshop-jobs.csv", stringifyCsv([title, header, ...rows], ";"), "utf8");
writeFileSync("samples/workshop-jobs.answers.json", `${JSON.stringify(answers, null, 2)}\n`);
const toRow = (cells: Cells): Row => cells.map((c) => (c === null || c === "" ? null : { value: c, type: typeof c === "number" ? Number : String }) as Row[number]);
await writeXlsxFile([title, header, ...rows].map(toRow), { sheet: "Jobs", columns: header.map(() => ({ width: 18 })) }).toFile("samples/workshop-jobs.xlsx");
console.log(`samples/: ${rows.length} rows`);
