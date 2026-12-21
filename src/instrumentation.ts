/** Next.js calls this once, before the first request. A wrong setting stops the server here, not at the first visitor. */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { getServer } = await import("./server/start");
  try {
    await getServer();
  } catch (error) {
    console.error(`Jobline did not start. ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
