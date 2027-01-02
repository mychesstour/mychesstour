import { Button } from "@/components/ui/button";
import {
  Card,
  CardAction,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Link } from "@/i18n/navigation";

export default function SectionCard({
  label,
  value,
  detail,
  link,
}: {
  label: string;
  value: string;
  detail?: string;
  link?: { href: string; text: string; label: string };
}) {
  return (
    <Card className="from-primary/5 to-card @container/card bg-gradient-to-t shadow-xs">
      <CardHeader>
        <CardDescription>{label}</CardDescription>
        <CardTitle className="text-text-primary text-2xl font-semibold tabular-nums @[250px]/card:text-3xl">
          {value}
        </CardTitle>
        {link && (
          <CardAction>
            <Button variant="outline" size="xs" asChild>
              <Link href={link.href} aria-label={link.label}>
                {link.text}
              </Link>
            </Button>
          </CardAction>
        )}
      </CardHeader>
      {detail && (
        <CardFooter className="text-muted-foreground text-sm">
          {detail}
        </CardFooter>
      )}
    </Card>
  );
}
