import { Card, Link, Tooltip, buttonVariants } from "@heroui/react";
import { ArrowUpRight } from "lucide-react";
import type { ReactNode } from "react";

type Props = { title: string; description: string; href: string; label: string; children: ReactNode };

export function OverviewLinkCard({ title, description, href, label, children }: Props) {
  return <div className="overview-link-card">
    <Card className="cutout-card">
      <Card.Header><Card.Title>{title}</Card.Title><Card.Description>{description}</Card.Description></Card.Header>
      <Card.Content>{children}</Card.Content>
    </Card>
    <Tooltip delay={200}>
      <Link href={href} aria-label={label} className={buttonVariants({ variant: "secondary", isIconOnly: true, className: "corner-action" })}>
        <ArrowUpRight aria-hidden="true" />
      </Link>
      <Tooltip.Content>{label}</Tooltip.Content>
    </Tooltip>
  </div>;
}
