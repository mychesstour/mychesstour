import Link from "next/link";
import {
  Card,
  CardAction,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import TournamentsTable from "@/app/admin/_components/TournamentsTable";
import type { AdminTournament } from "@/services/tournaments/admin-list";

interface PendingOrganization {
  id: string;
  name: string;
  email: string | null;
  created_at: string;
}

export interface AdminDashboardData {
  stats: {
    total_users: number;
    organizations: {
      total: number;
      pending: number;
      approved: number;
      rejected: number;
    };
    tournaments: {
      total: number;
      published: number;
      draft: number;
      cancelled: number;
    };
    total_registrations: number;
    platform_revenue_cents: number;
  };
  stuck_refunds: number | null;
  pending_organizations: PendingOrganization[];
  recent_tournaments: AdminTournament[];
}

function formatCents(cents: number): string {
  return `MYR ${(cents / 100).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

const formatCount = (count: number) => count.toLocaleString("en-MY");

function formatDate(instant: string): string {
  return new Date(instant).toLocaleDateString("en-MY", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kuala_Lumpur",
  });
}

function SectionCard({
  label,
  value,
  detail,
  href,
}: {
  label: string;
  value: string;
  detail: string;
  href?: string;
}) {
  return (
    <Card className="from-primary/5 to-card @container/card bg-gradient-to-t shadow-xs">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-text-primary text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">
          {value}
        </CardTitle>
        {href && (
          <CardAction>
            <Button variant="outline" size="xs" asChild>
              <Link href={href} aria-label={`View ${label.toLowerCase()}`}>
                View
              </Link>
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardFooter className="text-muted-foreground text-sm">
        {detail}
      </CardFooter>
    </Card>
  );
}

function Section({
  title,
  href,
  linkLabel,
  children,
}: {
  title: string;
  href: string;
  linkLabel: string;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-4">
        <h2 className="text-base font-bold">{title}</h2>
        <Button variant="outline" size="sm" asChild>
          <Link href={href} aria-label={linkLabel}>
            View all
          </Link>
        </Button>
      </div>
      {children}
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return (
    <p className="border-border text-muted-foreground rounded-lg border border-dashed px-4 py-10 text-center text-sm">
      {children}
    </p>
  );
}

function PendingApplications({
  organizations,
}: {
  organizations: PendingOrganization[];
}) {
  return (
    <div className="border-border overflow-hidden rounded-lg border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="px-4">Organization</TableHead>
            <TableHead>Email</TableHead>
            <TableHead className="px-4">Applied</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {organizations.map((organization) => (
            <TableRow key={organization.id}>
              <TableCell className="max-w-72 truncate px-4 py-3">
                <Link
                  href={`/admin/applications/${organization.id}`}
                  className="text-text-primary hover:text-gold-bright font-medium hover:underline"
                >
                  {organization.name}
                </Link>
              </TableCell>
              <TableCell className="text-muted-foreground">
                {organization.email ?? "–"}
              </TableCell>
              <TableCell className="px-4">
                {formatDate(organization.created_at)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function StuckRefundsAlert({ count }: { count: number | null }) {
  if (count === 0) return null;
  const message =
    count === null
      ? "Couldn't check for stuck refunds."
      : `${count} ${count === 1 ? "refund is" : "refunds are"} stuck. ${count === 1 ? "A player is" : "Players are"} still owed money.`;
  return (
    <Link
      href="/admin/refunds"
      role="alert"
      className="bg-danger/10 border-danger/30 text-danger flex items-center justify-between gap-3 rounded-lg border px-4 py-3 text-sm font-semibold"
    >
      <span>{message}</span>
      <span className="whitespace-nowrap">Review →</span>
    </Link>
  );
}

export default function AdminDashboardClient({
  data,
}: {
  data: AdminDashboardData;
}) {
  const { stats, stuck_refunds, pending_organizations, recent_tournaments } =
    data;
  const { organizations, tournaments } = stats;

  return (
    <div className="flex flex-col gap-6 px-4 py-6 lg:px-6">
      <h1 className="text-2xl font-bold">Platform Admin</h1>

      <StuckRefundsAlert count={stuck_refunds} />

      <div className="@container/main">
        <div className="grid grid-cols-1 gap-4 @xl/main:grid-cols-2 @5xl/main:grid-cols-4">
          <SectionCard
            label="Platform revenue"
            value={formatCents(stats.platform_revenue_cents)}
            detail="Commission from all tournaments"
          />
          <SectionCard
            label="Users"
            value={formatCount(stats.total_users)}
            detail={`${formatCount(stats.total_registrations)} tournament registrations`}
          />
          <SectionCard
            label="Tournaments"
            value={formatCount(tournaments.total)}
            detail={`${tournaments.published} published · ${tournaments.draft} draft · ${tournaments.cancelled} cancelled`}
            href="/admin/tournaments"
          />
          <SectionCard
            label="Organizations"
            value={formatCount(organizations.total)}
            detail={`${organizations.approved} approved · ${organizations.pending} pending · ${organizations.rejected} rejected`}
            href="/admin/applications"
          />
        </div>
      </div>

      <Section
        title="Pending Applications"
        href="/admin/applications"
        linkLabel="View all applications"
      >
        {pending_organizations.length === 0 ? (
          <Empty>No pending organization applications.</Empty>
        ) : (
          <PendingApplications organizations={pending_organizations} />
        )}
      </Section>

      <Section
        title="Recent Tournaments"
        href="/admin/tournaments"
        linkLabel="View all tournaments"
      >
        {recent_tournaments.length === 0 ? (
          <Empty>No tournaments on the platform yet.</Empty>
        ) : (
          <TournamentsTable tournaments={recent_tournaments} />
        )}
      </Section>
    </div>
  );
}
