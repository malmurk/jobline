// The forms around the main story: two people on one quote and one customer, corrections, settings and accounts.
import { expect, test, type Browser, type Page } from "@playwright/test";

/** Every visitor has a copy of the demo. A colleague has a browser of their own and works in the same copy. */
async function person(browser: Browser, role: "Owner" | "Office", colleague?: Page): Promise<Page> {
  const context = await browser.newContext();
  if (colleague) await context.addCookies((await colleague.context().cookies()).filter((c) => c.name === "jobline_visitor"));
  const page = await context.newPage();
  await page.goto("/sign-in");
  await page.getByRole("button", { name: role }).click();
  await expect(page.getByRole("heading", { name: "Board", level: 1 })).toBeVisible();
  return page;
}

async function jobWithQuote(page: Page, customer: string, price: string) {
  await page.goto("/jobs/new");
  await page.getByLabel("Name", { exact: true }).fill(customer);
  await page.getByLabel("Job title").fill("Door plate");
  await page.getByRole("button", { name: "Create the job" }).click();
  await page.getByRole("button", { name: "Write a quote" }).click();
  await page.getByRole("button", { name: "Add a line" }).click();
  await page.getByLabel("Line 1 description").fill("Brass plate");
  await page.getByLabel("Line 1 price").fill(price);
}

const row = (page: Page, name: string) => page.getByRole("row").filter({ hasText: name }).first();

test("two people edit one quote, and Escape does not throw the choice away", async ({ browser }) => {
  const owner = await person(browser, "Owner");
  const office = await person(browser, "Office", owner);
  await jobWithQuote(office, "Quote Conflict Cafe", "100");
  await office.getByRole("button", { name: "Save draft" }).click();
  await expect(office.getByText("Saved.")).toBeVisible();
  await owner.goto(office.url());

  await owner.getByLabel("Line 1 price").fill("150");
  await owner.getByLabel("Message to the customer").fill("Fitting included.");
  await office.getByLabel("Line 1 price").fill("120");
  await office.getByLabel("Deposit %").fill("25");
  await office.getByRole("button", { name: "Save draft" }).click();
  await expect(office.getByText("Saved.")).toBeVisible();
  await owner.getByRole("button", { name: "Save draft" }).click();

  const choice = owner.getByRole("form", { name: "Two versions" });
  await expect(choice).toContainText("€120.00");
  await expect(choice).toContainText("€150.00");
  await owner.keyboard.press("Escape");
  await owner.keyboard.press("Escape");
  await expect(choice).toBeVisible();
  await expect(choice.getByRole("button", { name: "Save the chosen version" })).toBeDisabled();
  await choice.getByLabel(/You typed.*€150\.00/).check();
  await choice.getByRole("button", { name: "Save the chosen version" }).click();
  await expect(choice).toHaveCount(0);

  // One price from the owner, the deposit from the office, the message only the owner wrote.
  await office.reload();
  await expect(office.getByLabel("Line 1 price")).toHaveValue("150.00");
  await expect(office.getByLabel("Deposit %")).toHaveValue("25");
  await expect(office.getByLabel("Message to the customer")).toHaveValue("Fitting included.");
});

test("two people edit one customer", async ({ browser }) => {
  const owner = await person(browser, "Owner");
  const office = await person(browser, "Office", owner);
  await jobWithQuote(office, "Customer Conflict Cafe", "10");
  for (const page of [owner, office]) {
    await page.goto("/customers?search=customer+conflict");
    await page.getByRole("button", { name: "Edit Customer Conflict Cafe" }).click();
  }
  const form = (page: Page) => page.getByRole("form", { name: "Edit Customer Conflict Cafe" });
  await form(owner).getByLabel("Phone").fill("555 0002");
  await form(owner).getByLabel("Contact").fill("Orla Keane");
  await form(office).getByLabel("Phone").fill("555 0001");
  await form(office).getByRole("button", { name: "Save customer" }).click();
  await expect(form(office)).toHaveCount(0);
  await expect(row(office, "Customer Conflict Cafe")).toContainText("555 0001");

  await form(owner).getByRole("button", { name: "Save customer" }).click();
  const choice = owner.getByRole("form", { name: "Two versions" });
  await choice.getByLabel(/saved.*555 0001/).check();
  await choice.getByRole("button", { name: "Save the chosen version" }).click();
  await expect(choice).toHaveCount(0);
  await expect(row(owner, "Customer Conflict Cafe")).toContainText("555 0001");
  await expect(row(owner, "Customer Conflict Cafe")).toContainText("Orla Keane");
});

test("a credit note lowers the price and the money paid ahead is refunded", async ({ browser }) => {
  const page = await person(browser, "Office");
  const money = (name: string) => page.locator(`[data-money="${name}"]`);
  await jobWithQuote(page, "Credit Note Cafe", "100");
  await page.getByRole("button", { name: "Save and get the approval link" }).click();
  await page.getByLabel("Answer given by phone or in person, by").fill("Finn Ashby");
  await page.getByRole("button", { name: "Record approved" }).click();
  await page.getByRole("button", { name: "Issue final invoice for €120.00" }).click();
  await expect(money("Owed")).toHaveText("€120.00");
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await expect(money("Paid")).toHaveText("€120.00");
  await expect(money("Owed")).toHaveText("€0.00");

  await page.getByRole("button", { name: /^Credit note for / }).click();
  const credit = page.getByRole("form", { name: /^Credit note for / });
  await credit.getByLabel("Amount with tax").fill("20");
  await credit.getByLabel("Reason, printed on the credit note").fill("Plate was scratched");
  await credit.getByLabel("The price goes down").check();
  await credit.getByRole("button", { name: "Issue credit note" }).click();
  await expect(credit).toHaveCount(0);
  await expect(row(page, "Plate was scratched")).toContainText("-€20.00");
  await expect(money("Agreed")).toHaveText("€100.00");
  await expect(money("Paid ahead")).toHaveText("€20.00");

  await page.getByLabel("Kind").selectOption("refund");
  await page.getByLabel("Amount", { exact: true }).fill("20");
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await expect(money("Paid")).toHaveText("€100.00");
  await expect(money("Paid ahead")).toHaveCount(0);
  await expect(row(page, "Refund")).toContainText("-€20.00");
});

test("settings are kept, and an account works until it is switched off", async ({ browser, playwright, baseURL }) => {
  const page = await person(browser, "Owner");
  await page.goto("/settings");
  await page.getByLabel("Days to pay").fill("21");
  await page.getByRole("button", { name: "Save company" }).click();
  await expect(page.getByText("Saved. Invoices already issued do not change.")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Days to pay")).toHaveValue("21");
  await page.getByLabel("Usual tax %").fill("a lot");
  await page.getByRole("button", { name: "Save company" }).click();
  await expect(page.getByText('"a lot" is not a percentage.')).toBeVisible();

  await page.getByLabel("Name", { exact: true }).fill("Greta Holt");
  await page.getByLabel("Email").fill("greta@fernhollow.example");
  await page.getByLabel("First password").fill("a long first one");
  await page.getByRole("button", { name: "Add account" }).click();
  const account = page.getByRole("listitem").filter({ hasText: "greta@fernhollow.example" });
  await expect(account).toBeVisible();
  const signIn = async (password: string) => {
    // Another browser in the same copy of the demo.
    const copy = (await page.context().cookies()).find((c) => c.name === "jobline_visitor")!;
    const visitor = await playwright.request.newContext({ baseURL: baseURL!, extraHTTPHeaders: { origin: baseURL!, cookie: `jobline_visitor=${copy.value}` } });
    return (await visitor.post("/api/session", { data: { email: "greta@fernhollow.example", password } })).status();
  };
  expect(await signIn("a long first one")).toBe(200);

  await account.getByLabel("New password").fill("a long second one");
  await account.getByRole("button", { name: "Save Greta Holt" }).click();
  await expect.poll(() => signIn("a long second one")).toBe(200);
  expect(await signIn("a long first one")).toBe(401);
  await account.getByLabel("Can sign in").uncheck();
  await account.getByRole("button", { name: "Save Greta Holt" }).click();
  await expect(account).toContainText("switched off");
  expect(await signIn("a long second one")).toBe(401);
});

test("on a phone the board shows one stage at a time, and compact cards are remembered", async ({ browser }) => {
  const page = await person(browser, "Office");
  await page.setViewportSize({ width: 390, height: 844 });
  const stage = (name: string) => page.locator(`section[data-stage="${name}"]`);
  await expect(stage("in_production")).toBeVisible();
  await page.getByRole("group", { name: "Stage to show" }).getByRole("button", { name: /^Ready/ }).click();
  await expect(stage("ready")).toBeVisible();
  await expect(stage("in_production")).toBeHidden();
  await page.getByRole("button", { name: "Compact" }).click();
  await expect(page.locator(".board[data-compact]")).toBeVisible();
  await page.reload();
  await expect(page.locator(".board[data-compact]")).toBeVisible();
});
