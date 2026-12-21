import { redirect } from "next/navigation";
import { caller } from "./load";

export default async function Home() {
  redirect((await caller()).actor ? "/board" : "/sign-in");
}
