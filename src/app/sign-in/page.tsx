import { SignInForm, ViewAs } from "@/views/session";
import { isDemo } from "../load";

export const metadata = { title: "Sign in" };

export default async function SignIn() {
  const demo = await isDemo();
  return (
    <main>
      <h1>Jobline</h1>
      {demo && <p>This is a demo with made-up data. It resets by itself every few hours. Pick a role to look around, no password needed.</p>}
      {demo ? <ViewAs /> : <SignInForm />}
    </main>
  );
}
