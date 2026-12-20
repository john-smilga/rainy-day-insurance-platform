import { CloudIcon, HomeIcon } from "@heroicons/react/20/solid";
import { useEffect, useState } from "react";
import { Account } from "./account";
import { type ApiStatus, checkApi } from "./api-status";
import { Badge } from "./components/badge";
import { DescriptionDetails, DescriptionList, DescriptionTerm } from "./components/description-list";
import { Heading, Subheading } from "./components/heading";
import { Navbar } from "./components/navbar";
import { Sidebar, SidebarBody, SidebarHeader, SidebarItem, SidebarLabel, SidebarSection } from "./components/sidebar";
import { SidebarLayout } from "./components/sidebar-layout";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/table";
import { Text } from "./components/text";
import { createOverviewView, loadOverview, type Overview, type OverviewView } from "./overview";
import type { Session } from "./session";
import { signOut } from "./session";
import { useSession } from "./use-session";

const badgeColor = { checking: "zinc", up: "lime", down: "red" } as const;
const claimColor: Record<string, "amber" | "sky" | "lime" | "red"> = { open: "amber", "in review": "sky", approved: "lime", rejected: "red" };

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (cents: number) => dollars.format(cents / 100);
const count = new Intl.NumberFormat("en-US");

function DatabaseContent({ companies, latestClaims }: Overview) {
  if (companies.length === 0) return <Text className="mt-2">The database is empty.</Text>;
  return (
    <>
      <Table className="mt-2">
        <TableHead>
          <TableRow>
            <TableHeader>Company</TableHeader>
            <TableHeader className="text-right">Policies</TableHeader>
            <TableHeader className="text-right">Claims</TableHeader>
            <TableHeader className="text-right">Claimed</TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {companies.map((company) => (
            <TableRow key={company.name}>
              <TableCell className="font-medium">{company.name}</TableCell>
              <TableCell className="text-right tabular-nums">{count.format(company.policies)}</TableCell>
              <TableCell className="text-right tabular-nums">{count.format(company.claims)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(company.claimedCents)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
      <Subheading className="mt-10">Latest claims</Subheading>
      <Table className="mt-2">
        <TableHead>
          <TableRow>
            <TableHeader>Policy</TableHeader>
            <TableHeader>Company</TableHeader>
            <TableHeader>What happened</TableHeader>
            <TableHeader>Status</TableHeader>
            <TableHeader className="text-right">Amount</TableHeader>
            <TableHeader>Reported</TableHeader>
            <TableHeader>Through</TableHeader>
            <TableHeader>Decided</TableHeader>
          </TableRow>
        </TableHead>
        <TableBody>
          {latestClaims.map((claim) => (
            <TableRow key={claim.policyNumber}>
              <TableCell className="tabular-nums">{claim.policyNumber}</TableCell>
              <TableCell>{claim.company}</TableCell>
              <TableCell>{claim.description}</TableCell>
              <TableCell>
                <Badge color={claimColor[claim.status] ?? "zinc"}>{claim.status}</Badge>
              </TableCell>
              <TableCell className="text-right tabular-nums">{money(claim.amountCents)}</TableCell>
              <TableCell className="tabular-nums">{claim.reportedOn}</TableCell>
              <TableCell>{claim.channel ?? "–"}</TableCell>
              <TableCell className="tabular-nums">{claim.decidedOn ?? "–"}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </>
  );
}

/** The overview, or what stands in its place. */
export function OverviewArea({ view }: { view: OverviewView }) {
  if (view.kind === "shown") return <DatabaseContent {...view.overview} />;
  const message = {
    loading: "Loading…",
    failed: "The data cannot be loaded.",
    "no-organisation": "Your account has no organisation yet.",
    "organisation-unavailable": "Your organisation's data cannot be loaded right now.",
  }[view.kind];
  return <Text className="mt-2">{message}</Text>;
}

export function App() {
  const [api, setApi] = useState<ApiStatus | "checking">("checking");
  const session = useSession();
  const [shown, setShown] = useState<{ session: Session | "loading"; view: OverviewView }>();
  const [overviews] = useState(() => createOverviewView(loadOverview, (forSession, view) => setShown({ session: forSession, view })));
  // Only what belongs to the session of this moment counts, so nothing of an earlier one shows even for one frame.
  const view: OverviewView = shown?.session === session ? shown.view : { kind: "loading" };
  const organisation = session !== "loading" && session.kind === "signed-in" && typeof session.organisation === "object" ? session.organisation : null;
  const [signOutFailed, setSignOutFailed] = useState(false);

  const handleSignOut = () => {
    setSignOutFailed(false);
    void signOut().then((done) => {
      if (done) window.location.assign("/");
      else setSignOutFailed(true);
    });
  };

  useEffect(() => {
    const controller = new AbortController();
    void checkApi(controller.signal).then((status) => {
      if (!controller.signal.aborted) setApi(status);
    });
    return () => controller.abort();
  }, []);

  // Every answer about the session, even the same one again, loads the overview again.
  useEffect(() => {
    overviews.sessionChanged(session);
    return () => overviews.stop();
  }, [overviews, session]);

  return (
    <SidebarLayout
      navbar={<Navbar />}
      sidebar={
        <Sidebar>
          <SidebarHeader>
            <SidebarItem href="/">
              <CloudIcon />
              <SidebarLabel>Rainy Day</SidebarLabel>
            </SidebarItem>
          </SidebarHeader>
          <SidebarBody>
            <SidebarSection>
              <SidebarItem href="/" current>
                <HomeIcon />
                <SidebarLabel>Home</SidebarLabel>
              </SidebarItem>
            </SidebarSection>
          </SidebarBody>
          <Account session={session} onSignOut={handleSignOut} signOutFailed={signOutFailed} />
        </Sidebar>
      }
    >
      <Heading>{organisation?.name ?? "Rainy Day Insurance Platform"}</Heading>
      <Subheading className="mt-8">System status</Subheading>
      <DescriptionList className="mt-2">
        <DescriptionTerm>API</DescriptionTerm>
        <DescriptionDetails>
          <Badge color={badgeColor[api]}>{api}</Badge>
        </DescriptionDetails>
      </DescriptionList>
      <Subheading className="mt-10">Insurance companies</Subheading>
      <OverviewArea view={view} />
    </SidebarLayout>
  );
}
