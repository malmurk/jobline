// The whole story in a real browser: messy file, quote, approval by the customer, invoice, part payment.
import { expect, test } from "@playwright/test";

test("import the messy file, quote, approve, invoice, part payment", async ({ page, browser }) => {
  const problems: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !m.text().includes("status of 409")) problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(e.message));

  await page.goto("/");
  await page.getByRole("button", { name: "Office" }).click();
  await expect(page.getByRole("heading", { name: "Board", level: 1 })).toBeVisible();

  // The messy file: five cells to fix or rows to skip, two names to settle.
  await page.getByRole("link", { name: "Import" }).click();
  await page.getByLabel("Spreadsheet, XLSX or CSV").setInputFiles("samples/workshop-jobs.xlsx");
  await page.getByRole("button", { name: "Upload and check" }).click();
  const counts = page.getByRole("status").filter({ hasText: "to fix" });
  await expect(counts).toContainText("5 to fix");
  const importButton = page.getByRole("button", { name: /^Import \d+ jobs$/ });
  await expect(importButton).toBeDisabled();
  for (const [label, value] of [["Row 9 Due date", "28/03/2026"], ["Row 10 Email", "ines@marrowdale.example"], ["Row 11 Price", ""], ["Row 14 Status", "Approved"]] as const) {
    await page.getByLabel(label, { exact: true }).fill(value);
    await page.getByLabel(label, { exact: true }).blur();
  }
  await expect(counts).toContainText("1 to fix");
  await page.getByLabel("Skip row 15").check();
  await page.getByLabel("Skip row 17").check();
  for (const name of ["Tamsey Bakery", "Orrinford Dental"]) await page.getByLabel(`Yes, use ${name}`).check();
  await expect(importButton).toHaveText("Import 13 jobs");
  await importButton.click();
  await expect(page.getByText(/^Imported 13 jobs and \d new customers/)).toBeVisible();

  // The enquiry that had no price in the file.
  await page.getByRole("link", { name: "Jobs", exact: true }).click();
  await page.getByLabel("Search").fill("fennick florist projecting");
  await page.getByRole("button", { name: "Show" }).click();
  await page.getByRole("link", { name: /Projecting sign/ }).first().click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Projecting sign");
  const money = (name: string) => page.locator(`[data-money="${name}"]`);

  await page.getByRole("button", { name: "Write a quote" }).click();
  await page.getByRole("button", { name: "Add a line" }).click();
  await page.getByLabel("Line 1 description").fill("Projecting sign, 600 mm round");
  await page.getByLabel("Line 1 quantity").fill("1.5");
  await page.getByLabel("Line 1 price").fill("333,33");
  await page.getByRole("button", { name: "Save and get the approval link" }).click();
  await page.getByRole("button", { name: "Show the link for the customer" }).click();
  const link = await page.getByLabel("Approval link").inputValue();
  expect(link).toContain("/q/");

  // In the demo a link opens only for the visitor who made it, and says so to anybody else.
  const stranger = await (await browser.newContext()).newPage();
  await stranger.goto(link);
  await expect(stranger.getByText("opens only in the browser that made it")).toBeVisible();
  const customer = await page.context().newPage();
  await customer.goto(link);
  await expect(customer.getByRole("heading", { level: 1 })).toContainText("Quote");
  await expect(customer.getByText("€600.00")).toBeVisible(); // 1.5 x 333.33 = 500.00, and 20% tax
  await customer.getByLabel("Your name").fill("Orla Keane");
  await customer.getByRole("button", { name: "Approve this quote" }).click();
  await expect(customer.getByText("Approved by Orla Keane")).toBeVisible();

  await page.reload();
  await page.getByRole("button", { name: "Issue deposit invoice for €300.00" }).click();
  await expect(money("Owed")).toHaveText("€300.00");
  await page.getByLabel("Amount", { exact: true }).fill("120,50");
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await expect(money("Paid")).toHaveText("€120.50");
  await expect(money("Owed")).toHaveText("€179.50");
  await expect(money("Still to invoice")).toHaveText("€300.00");

  // More than is owed is asked about first.
  await page.getByLabel("Amount", { exact: true }).fill("200");
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await expect(page.getByText("Only €179.50 is owed.")).toBeVisible();
  await expect(money("Paid")).toHaveText("€120.50");

  // The crew sees the board without any amount.
  await page.getByRole("button", { name: "Crew" }).click();
  await expect(page.getByRole("heading", { name: "Board", level: 1 })).toBeVisible();
  await expect(page.getByRole("link", { name: "Money" })).toHaveCount(0);
  expect(await page.locator("main").innerText()).not.toContain("€");

  expect(problems).toEqual([]);
});

test("two people edit one job and nothing is lost silently", async ({ browser }) => {
  // The visitor cookie names the copy of the demo, so two browsers with the same one work in the same company.
  const first = await browser.newContext();
  await first.request.post("/api/session/view-as", { data: { role: "owner" }, headers: { origin: new URL(test.info().project.use.baseURL!).origin } });
  const visitor = (await first.cookies()).find((c) => c.name === "jobline_visitor")!;
  const people = await Promise.all(["Owner", "Office"].map(async (role) => {
    const context = await browser.newContext();
    await context.addCookies([visitor]);
    const page = await context.newPage();
    await page.goto("/sign-in");
    await page.getByRole("button", { name: role }).click();
    await expect(page.getByRole("heading", { name: "Board", level: 1 })).toBeVisible();
    return page;
  }));
  const [owner, office] = people as [typeof people[0], typeof people[0]];
  await office.goto("/jobs/new");
  await office.getByLabel("Name", { exact: true }).fill("Conflict Cafe");
  await office.getByLabel("Job title").fill("First title");
  await office.getByRole("button", { name: "Create the job" }).click();
  await expect(office.getByRole("heading", { level: 1 })).toContainText("First title");
  await owner.goto(office.url());

  await office.getByLabel("Title").fill("Office title");
  await owner.getByLabel("Title").fill("Owner title");
  await owner.getByLabel("Site address").fill("2 Quay Street");
  await office.getByRole("button", { name: "Save", exact: true }).click();
  await expect(office.getByText("Saved.")).toBeVisible();
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  const table = owner.getByRole("form", { name: "Two versions" });
  await expect(table).toContainText("Office title");
  await expect(table).toContainText("Owner title");
  await expect(table.getByRole("button", { name: "Save the chosen version" })).toBeDisabled();
  await table.getByLabel("Owner title").check();
  await table.getByRole("button", { name: "Save the chosen version" }).click();
  await expect(owner.getByRole("heading", { level: 1 })).toContainText("Owner title");
  await expect(owner.getByText("Site: 2 Quay Street")).toBeVisible();
});

test("a card moves with the keyboard and with the mouse", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Office" }).click();
  const column = (stage: string) => page.locator(`[data-stage="${stage}"]`);
  const card = column("approved").getByRole("listitem").first();
  const number = (await card.getByRole("link").innerText()).split(/\s/)[0]!;
  // Not dragTo: it scrolls before the first move, and the browser then starts no drag.
  await card.hover();
  const box = (await card.boundingBox())!;
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 10, box.y + box.height / 2 + 10, { steps: 3 });
  const target = column("in_production").getByRole("heading").first();
  await target.hover();
  await target.hover();
  await page.mouse.up();
  await expect(page.getByRole("status").filter({ hasText: `Job ${number} is now in In production.` })).toBeVisible();
  // The message comes first, the refreshed board right after it.
  await expect(column("in_production").getByRole("link", { name: new RegExp(`^${number} `) })).toBeVisible();
  const select = page.getByLabel(`Move job ${number} to`);
  await select.focus();
  await select.selectOption("ready");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(column("ready").getByRole("link", { name: new RegExp(`^${number} `) })).toBeFocused();
});

test("every page carries the security headers and allows no script without the nonce", async ({ request }) => {
  const first = await request.get("/sign-in");
  const policy = first.headers()["content-security-policy"]!;
  const nonce = /'nonce-([^']+)'/.exec(policy)![1]!;
  expect(policy).not.toContain("unsafe-inline");
  expect(policy).not.toContain("unsafe-eval");
  const scripts = [...(await first.text()).matchAll(/<script\b[^>]*>/g)].map((m) => m[0]);
  expect(scripts.length).toBeGreaterThan(0);
  for (const script of scripts) expect(script).toContain(`nonce="${nonce}"`);
  expect(first.headers()).toMatchObject({ "x-content-type-options": "nosniff", "x-frame-options": "DENY", "referrer-policy": "same-origin" });
  expect(first.headers()["x-powered-by"]).toBeUndefined();
  expect((await request.get("/sign-in")).headers()["content-security-policy"]).not.toContain(nonce);
});
