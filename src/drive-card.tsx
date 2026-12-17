import { Button, Card, Popover } from "@heroui/react";
import { ArrowUpRight } from "lucide-react";
import { driveLabels } from "./contracts";
import { decimal, Sparkline, SvgMeter } from "./presentation";

const driveTones = { energy: "mint", certainty: "lavender", competence: "sky", affiliation: "peach" } as const;

type DriveCardProps = {
  drive: keyof typeof driveLabels;
  value?: number;
  target?: number;
  floor?: number;
  series: number[];
};

export function DriveCard({ drive, value, target, floor, series }: DriveCardProps) {
  const label = driveLabels[drive];
  const tone = driveTones[drive];
  return <div className="drive-tile" data-tone={tone}>
    <Card className="drive-stat cutout-card">
      <Card.Header><Card.Title>{label}</Card.Title></Card.Header>
      <Card.Content>
        <div className="drive-reading"><strong>{value === undefined ? "—" : decimal.format(value)}</strong>
          {series.length > 1 && <Sparkline series={series} label={label} />}
        </div>
        <SvgMeter value={value} target={target} floor={floor} tone={tone} />
        <small>设定点 <b>{target === undefined ? "—" : decimal.format(target)}</b></small>
      </Card.Content>
    </Card>
    <Popover>
      <Button variant="secondary" isIconOnly aria-label={label + "采样详情"} className="corner-action"><ArrowUpRight aria-hidden="true" /></Button>
      <Popover.Content placement="bottom end" className="max-w-64"><Popover.Dialog>
        <Popover.Heading>{label}采样详情</Popover.Heading>
        {value === undefined ? <p className="small-note">授权后可查看当前实例的采样。</p> :
          <dl className="drive-detail"><div><dt>当前值</dt><dd>{decimal.format(value)}</dd></div>
            {target !== undefined && <div><dt>设定点</dt><dd>{decimal.format(target)}</dd></div>}
            {floor !== undefined && <div><dt>外部感知精力阈值</dt><dd>{decimal.format(floor)}</dd></div>}
            <div><dt>近期采样数</dt><dd>{series.length}</dd></div>
            {series.length > 0 && <div><dt>采样范围</dt><dd>{decimal.format(Math.min(...series))} – {decimal.format(Math.max(...series))}</dd></div>}
          </dl>}
      </Popover.Dialog></Popover.Content>
    </Popover>
  </div>;
}
