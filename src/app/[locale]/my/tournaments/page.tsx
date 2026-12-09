import { redirect } from "next/navigation";
import { localePath } from "@/i18n/server";

// My Tournaments moved to the personal-account dashboard at /my. This route is
// kept as a redirect so existing links/bookmarks continue to resolve.
export default async function MyTournamentsRedirect() {
  redirect(await localePath("/my"));
}
