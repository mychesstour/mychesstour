import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export default function TitledCard({
  title,
  titleId,
  children,
}: {
  title: string;
  titleId?: string;
  children: React.ReactNode;
}) {
  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle>
          <h2
            id={titleId}
            className="font-cinzel text-text-primary text-base font-semibold tracking-wider"
          >
            {title}
          </h2>
        </CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}
