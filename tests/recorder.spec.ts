import { test, expect } from "@playwright/test";
test("record, revisit, share, revoke and delete", async ({ page }) => {
  page.on("pageerror", (e) => console.error(e.message));
  page.on("console", (e) => {
    if (e.type() === "error") console.error(e.text());
  });
  await page.goto("/");
  await expect(page.getByText("No recordings yet")).toBeVisible();
  await page.screenshot({ path: "test-results/home.png" });
  await page.getByRole("button", { name: "Start recording" }).click();
  await expect(page.getByText(/saved to server/)).toBeVisible({
    timeout: 12000,
  });
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.getByText("Resume").click();
  await page.getByRole("button", { name: "Stop recording" }).click();
  await expect(page.getByRole("dialog")).toBeVisible({ timeout: 12000 });
  await page.getByLabel("Title", { exact: true }).fill("Audio test");
  await page.getByText("Save changes").click();
  await page.reload();
  await page.getByRole("button", { name: "Play Audio test" }).click();
  await expect(page.getByLabel("Pause playback")).toBeVisible();
  await page.setViewportSize({ width: 375, height: 800 });
  await page.screenshot({ path: "test-results/mobile.png" });
  await page.getByLabel("Recording details").click();
  await page.getByText("Create share link").click();
  const link = await page.locator("input[readonly]").inputValue();
  const other = await page.context().newPage();
  await other.goto(link);
  await expect(other.getByText("Audio test")).toBeVisible();
  await page.getByText("Revoke link").click();
  await expect(page.getByText("Create share link")).toBeVisible();
  await other.reload();
  await expect(other.getByText(/Link unavailable/)).toBeVisible();
  await page.getByText("Delete", { exact: true }).click();
  await page.getByText("Delete permanently", { exact: true }).click();
  await expect(page.getByText("No recordings yet")).toBeVisible();
});

test("recover an interrupted recording after a reload", async ({ page }) => {
  await page.goto("/");
  await page.getByLabel("Start recording").click();
  await expect(page.getByText(/saved to server/)).toBeVisible({
    timeout: 10000,
  });
  await page.route("**/chunk", (route) => route.abort());
  await expect(page.getByText(/buffered on device/)).toBeVisible({
    timeout: 10000,
  });
  await page.unroute("**/chunk");
  await page.reload();
  await page.getByText("Recover", { exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible({ timeout: 12000 });
  await page.getByText("Delete", { exact: true }).click();
  await page.getByText("Delete permanently", { exact: true }).click();
  await expect(page.getByText("No recordings yet")).toBeVisible();
});
