import { PickRole, SignInForm } from "@/views/session";
import { isDemo } from "../load";

export const metadata = { title: "Sign in" };

export default async function SignIn() {
  const demo = await isDemo();
  return (
    <main className="gantry">
      <div className="sign sign-green"><div>
        <h1>Jobline</h1>
        <p className="lede">From enquiry to paid, without the shared spreadsheet.</p>
        {demo ? <PickRole /> : <SignInForm />}
        {demo && <p className="small">Pick a role to look around, no password needed. The workshop, its customers and all amounts are made up. You get your own copy: nobody else sees what you type or upload, and it is deleted after a few hours.</p>}
      </div></div>
    </main>
  );
}
