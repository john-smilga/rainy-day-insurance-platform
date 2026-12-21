import { ArrowLeftStartOnRectangleIcon, ArrowRightStartOnRectangleIcon } from "@heroicons/react/20/solid";
import { SidebarFooter, SidebarHeading, SidebarItem, SidebarLabel, SidebarSection } from "./components/sidebar";
import { Text } from "./components/text";
import { ROLE_LABELS } from "./permissions";
import type { Session } from "./session";

/** The foot of the sidebar: a way to sign in, or who is signed in with a way out. Nothing while it is unknown or off. */
export function Account({ session, onSignOut, signOutFailed = false }: { session: Session | "loading"; onSignOut: () => void; signOutFailed?: boolean }) {
  if (session === "loading" || session.kind === "unavailable") return null;
  if (session.kind === "signed-out") {
    return (
      <SidebarFooter>
        <SidebarSection>
          <SidebarItem href="/sign-in">
            <ArrowRightStartOnRectangleIcon />
            <SidebarLabel>Sign in</SidebarLabel>
          </SidebarItem>
        </SidebarSection>
      </SidebarFooter>
    );
  }
  return (
    <SidebarFooter>
      <SidebarSection>
        <SidebarHeading>{session.name}</SidebarHeading>
        {session.role && <Text className="-mt-1 mb-1 px-2 text-xs/5">{ROLE_LABELS[session.role]}</Text>}
        <SidebarItem onClick={onSignOut}>
          <ArrowLeftStartOnRectangleIcon />
          <SidebarLabel>Sign out</SidebarLabel>
        </SidebarItem>
        {signOutFailed && (
          <Text role="alert" className="px-2">
            Sign-out failed. Try again.
          </Text>
        )}
      </SidebarSection>
    </SidebarFooter>
  );
}
