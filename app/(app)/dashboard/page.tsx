import { redirect } from "next/navigation";

// /dashboard had no page of its own — the dashboard IS the home page
// ("/" renders the signed-in dashboard, the public homepage otherwise),
// so the URL 404'd ("This room does not exist") even though the sidebar
// and the open-call tool link to it. Redirect to "/" instead.
export default function DashboardPage() {
  redirect("/");
}
