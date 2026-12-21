import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { seesMoney } from "@/domain/roles";
import { OFFICE, staff, uuid, type Context } from "../actions/define";
import { files } from "../db/schema";
import { AppError, notFound } from "../errors";
import { addEvent, findJob } from "../jobs/store";

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
const DEMO_TOTAL_BYTES = 200 * 1024 * 1024;

const ascii = (bytes: Uint8Array, from: number, to: number) => String.fromCharCode(...bytes.subarray(from, to));

/** The type comes from the content. The name and the type sent by the browser are not trusted. */
export function sniffType(bytes: Uint8Array): string | null {
  if (ascii(bytes, 0, 5) === "%PDF-") return "application/pdf";
  if (ascii(bytes, 1, 4) === "PNG" && bytes[0] === 0x89) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return "image/webp";
  return null;
}

export const cleanFileName = (name: string): string =>
  name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f"<>:|?*]/g, "").trim().slice(-150) || "file";

export async function addFile(context: Context, input: { jobId: string; name: string; bytes: Uint8Array; officeOnly: boolean }) {
  const { db, actor, now, config } = context;
  await findJob(db, actor, input.jobId);
  if (input.bytes.length > MAX_FILE_BYTES) throw new AppError(413, "file_too_large", "A file can be up to 5 MB.");
  const mime = sniffType(input.bytes);
  if (!mime) throw new AppError(415, "file_type", "Only PDF, PNG, JPEG and WebP files can be added.");
  if (config.demo) {
    const [used] = await db.select({ bytes: sql`coalesce(sum(${files.size}), 0)`.mapWith(Number) }).from(files);
    if (used!.bytes + input.bytes.length > DEMO_TOTAL_BYTES) throw new AppError(429, "demo_limit", "The demo is full. It resets by itself in a few hours.");
  }
  const officeOnly = seesMoney(actor.role) && input.officeOnly;
  const name = cleanFileName(input.name);
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(files).values({
      jobId: input.jobId, name, mime, size: input.bytes.length, officeOnly, data: input.bytes,
      uploadedBy: actor.id, uploadedByName: actor.name, createdAt: now,
    }).returning({ id: files.id });
    await addEvent(tx, { jobId: input.jobId, actorName: actor.name, kind: "file", officeOnly, summary: `Added the file ${name}`, at: now });
    return { fileId: row!.id, name, mime };
  });
}

export async function readFile({ db, actor }: Context, fileId: string) {
  const [file] = await db.select().from(files)
    .where(and(eq(files.id, fileId), seesMoney(actor.role) ? undefined : eq(files.officeOnly, false)));
  if (!file) throw notFound("File");
  await findJob(db, actor, file.jobId);
  return file;
}

export const removeFile = staff({
  summary: "Remove a file from a job",
  roles: OFFICE, writes: true, errors: ["not_found"],
  input: z.object({ fileId: uuid }),
  async run(context, { fileId }) {
    const { db, actor, now } = context;
    const file = await readFile(context, fileId);
    return db.transaction(async (tx) => {
      await tx.delete(files).where(eq(files.id, fileId));
      await addEvent(tx, { jobId: file.jobId, actorName: actor.name, kind: "file", officeOnly: file.officeOnly, summary: `Removed the file ${file.name}`, at: now });
      return { fileId };
    });
  },
});
