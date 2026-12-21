import { CheckCircleIcon, ClipboardDocumentListIcon, CloudIcon, DocumentTextIcon, HomeIcon } from "@heroicons/react/20/solid";
import { useEffect, useState } from "react";
import { Account } from "./account";
import { type ApiStatus, checkApi } from "./api-status";
import { ClaimDetailPage, ClaimListPage, Description, NewClaimPage, statusColor } from "./claims-pages";
import { ConditionLibraryPage } from "./condition-library-page";
import { Badge } from "./components/badge";
import { DescriptionDetails, DescriptionList, DescriptionTerm } from "./components/description-list";
import { Heading, Subheading } from "./components/heading";
import { Navbar } from "./components/navbar";
import { Sidebar, SidebarBody, SidebarHeader, SidebarItem, SidebarLabel, SidebarSection } from "./components/sidebar";
import { SidebarLayout } from "./components/sidebar-layout";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./components/table";
import { Text } from "./components/text";
import { money } from "./money";
import { type Claim, createOverviewView, loadOverview, type Overview, type OverviewView } from "./overview";
import type { Page } from "./pages";
import { allows } from "./permissions";
import type { Session } from "./session";
import { signOut } from "./session";
import { TasksPage } from "./tasks-page";
import { useSession } from "./use-session";

const badgeColor = { checking: "zinc", up: "lime", down: "red" } as const;

const count = new Intl.NumberFormat("en-US");

/** The key of a latest claim: its id, or for an older API that sends none, its policy and place in the list. */
export const claimKey = (claim: Claim, index: number) => (claim.id === undefined ? `${claim.policyNumber} ${index}` : String(claim.id));

/** Everyone's overview: the companies and their number of policies, and nothing about claims. */
function PublicContent({ companies }: Overview) {
  if (companies.length === 0) return <Text className="mt-2">The database is empty.</Text>;
  return (
    <Table className="mt-2">
      <TableHead>
        <TableRow>
          <TableHeader>Company</TableHeader>
          <TableHeader className="text-right">Policies</TableHeader>
        </TableRow>
      </TableHead>
      <TableBody>
        {companies.map((company) => (
          <TableRow key={company.name}>
            <TableCell className="font-medium">{company.name}</TableCell>
            <TableCell className="text-right tabular-nums">{count.format(company.policies)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** The overview of the person's own organisation, with its claims. */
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
          {latestClaims.map((claim, index) => (
            <TableRow key={claimKey(claim, index)}>
              <TableCell className="tabular-nums">{claim.policyNumber}</TableCell>
              <TableCell>{claim.company}</TableCell>
              <TableCell>
                <Description text={claim.description} />
              </TableCell>
              <TableCell>
                <Badge color={statusColor[claim.status] ?? "zinc"}>{claim.status}</Badge>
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
  if (view.kind === "shown") return view.scope === "public" ? <PublicContent {...view.overview} /> : <DatabaseContent {...view.overview} />;
  const message = {
    loading: "Loading…",
    failed: "The data cannot be loaded.",
    "no-organisation": "Your account has no organisation yet.",
    "organisation-unavailable": "Your organisation's data cannot be loaded right now.",
  }[view.kind];
  return <Text className="mt-2">{message}</Text>;
}

/** The start page: the state of the API, and the overview that belongs to the session of this moment. */
function Home({ session }: { session: Session | "loading" }) {
  const [api, setApi] = useState<ApiStatus | "checking">("checking");
  const [shown, setShown] = useState<{ session: Session | "loading"; view: OverviewView }>();
  const [overviews] = useState(() => createOverviewView(loadOverview, (forSession, view) => setShown({ session: forSession, view })));
  // Only what belongs to the session of this moment counts, so nothing of an earlier one shows even for one frame.
  const view: OverviewView = shown?.session === session ? shown.view : { kind: "loading" };
  const organisation = organisationOf(session);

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
    <>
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
    </>
  );
}

const organisationOf = (session: Session | "loading") =>
  session !== "loading" && session.kind === "signed-in" && typeof session.organisation === "object" ? session.organisation : null;

/** The content of a page other than the sign-in. */
function PageContent({ page, session }: { page: Exclude<Page, { kind: "sign-in" }>; session: Session | "loading" }) {
  if (page.kind === "claims") return <ClaimListPage session={session} />;
  if (page.kind === "new-claim") return <NewClaimPage session={session} />;
  if (page.kind === "claim") return <ClaimDetailPage session={session} id={page.id} />;
  if (page.kind === "condition-library") return <ConditionLibraryPage session={session} />;
  if (page.kind === "tasks") return <TasksPage session={session} />;
  return <Home session={session} />;
}

/**
 * The sidebar's links. My tasks and Claims show only to a person with an organisation, whose API also has claims; the
 * condition library only to one of them who may change it.
 */
export function Navigation({ page, session }: { page: Page; session: Session | "loading" }) {
  const onClaims = page.kind === "claims" || page.kind === "new-claim" || page.kind === "claim";
  return (
    <SidebarSection>
      <SidebarItem href="/" current={page.kind === "home"}>
        <HomeIcon />
        <SidebarLabel>Home</SidebarLabel>
      </SidebarItem>
      {organisationOf(session) !== null && (
        <SidebarItem href="/tasks" current={page.kind === "tasks"}>
          <CheckCircleIcon />
          <SidebarLabel>My tasks</SidebarLabel>
        </SidebarItem>
      )}
      {organisationOf(session) !== null && (
        <SidebarItem href="/claims" current={onClaims}>
          <DocumentTextIcon />
          <SidebarLabel>Claims</SidebarLabel>
        </SidebarItem>
      )}
      {organisationOf(session) !== null && session !== "loading" && allows(session, "library.manage") && (
        <SidebarItem href="/condition-library" current={page.kind === "condition-library"}>
          <ClipboardDocumentListIcon />
          <SidebarLabel>Condition library</SidebarLabel>
        </SidebarItem>
      )}
    </SidebarSection>
  );
}

export function App({ page }: { page: Exclude<Page, { kind: "sign-in" }> }) {
  const session = useSession();
  const [signOutFailed, setSignOutFailed] = useState(false);

  const handleSignOut = () => {
    setSignOutFailed(false);
    void signOut().then((done) => {
      if (done) window.location.assign("/");
      else setSignOutFailed(true);
    });
  };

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
            <Navigation page={page} session={session} />
          </SidebarBody>
          <Account session={session} onSignOut={handleSignOut} signOutFailed={signOutFailed} />
        </Sidebar>
      }
    >
      <PageContent page={page} session={session} />
    </SidebarLayout>
  );
}
