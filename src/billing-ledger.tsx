import { Accordion, Button, Card, Chip, Label, Link, Meter, SearchField, buttonVariants } from "@heroui/react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ArrowUpRight, ReceiptText, RefreshCw } from "lucide-react";
import { useState } from "react";
import { ApiError, taskRoleName } from "./contracts";
import { chargeNames, distinctAttempts, money, summarizeCharges, type Attempt, type CacheReceipts } from "./billing-data";
import { queryCosts } from "./billing-api";
import { Picker } from "./picker";
import { dateTime } from "./presentation";
import { paths } from "./routing";
import "./billing-ui.css";

export function useBillingLedger(token: string, enabled: boolean, scope: string, logical: string) {
  return useInfiniteQuery({
    queryKey: ["pcs", "billing", "ledger", scope, logical],
    enabled, retry: false, gcTime: 0, refetchOnWindowFocus: false,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ signal, pageParam }) => queryCosts(token, signal, pageParam, logical || undefined),
    getNextPageParam: page => page.next,
    select: ({ pages }) => ({ rows: distinctAttempts(pages), gaps: new Set(pages.flatMap(page => page.gaps)),
      cache:pages[0].cache, total:pages[0].total, totals:pages[0].totals }),
    // A historical page is kept stable while reading. Refresh recent receipts only.
    refetchInterval: query => query.state.status === "success" && query.state.data?.pages.length === 1 ? 15000 : false,
  });
}

export function ChargeLabel({ row }: { row?: Attempt }) {
  if (!row) return <span className="small-note">未匹配</span>;
  return <span className="billing-charge">
    {row.amount && row.currency && <strong>{money(row.amount, row.currency)}</strong>}
    <span>{chargeNames[row.status]}</span>
  </span>;
}

function CostSummary({ totals }: { totals: ReturnType<typeof summarizeCharges> }) {
  const eligible = totals.measured + totals.unknown;
  return <dl className="billing-totals">
    <div><dt>平台扣款</dt><dd>{totals.reported.length ? totals.reported.map(total => <span key={total}>{total}</span>) : "—"}</dd></div>
    <div><dt>估算费用</dt><dd>{totals.estimated.length ? totals.estimated.map(total => <span key={total}>{total}</span>) : "—"}</dd></div>
    {totals.plugin.length > 0 && <div><dt>插件自报费用</dt><dd>{totals.plugin.map(total => <span key={total}>{total}</span>)}</dd></div>}
    <div><dt>费用覆盖</dt><dd>{eligible ? totals.measured + " / " + eligible : "—"}</dd>
      {eligible > 0 && <Meter aria-label="费用覆盖" value={totals.measured} maxValue={eligible} size="sm" color="success">
        <Meter.Track><Meter.Fill /></Meter.Track>
      </Meter>}
    </div>
    <div><dt>未完整计价</dt><dd>{totals.unknown} <small>次</small></dd><small>另有 {totals.offline} 次离线</small></div>
  </dl>;
}

const percent = new Intl.NumberFormat("zh-CN", { style: "percent", maximumFractionDigits: 2 });
function CacheSummary({ cache }: { cache: CacheReceipts }) {
  return <section aria-label="回执缓存占比" className="grid gap-2 rounded-2xl bg-surface-secondary p-4 text-sm">
    <h3 className="font-semibold">回执缓存占比</h3>
    <dl className="grid gap-3 sm:grid-cols-2">
      {(["llm", "jev"] as const).map(key => {
        const { attempts, reported, input, cached_input, hit_ratio } = cache[key];
        return <div key={key} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 tabular-nums">
          <dt>{key === "llm" ? "生成模型" : "Jev"}</dt>
          <dd className="font-semibold">{hit_ratio === null ? "暂无样本" : percent.format(hit_ratio)}</dd>
          <dd className="small-note">有效回执 {reported} / {attempts}</dd>
          {reported > 0 && <dd className="small-note">命中 {cached_input.toLocaleString()} / {input.toLocaleString()} 输入 Token</dd>}
        </div>;
      })}
    </dl>
    <p className="small-note">按有效回执的输入量加权。未报告的调用不计作零命中。</p>
  </section>;
}

function AttemptDetails({ row }: { row: Attempt }) {
  return <section className="billing-details" aria-label="本次计费依据">
    {row.reason && <p className="small-note">{row.reason}</p>}
    <dl>{row.details.map(({ label, value }, index) => <div key={label+index}><dt>{label}</dt><dd>{value}</dd></div>)}
      {row.remote_name && <div><dt>远端模型</dt><dd>{row.remote_name}</dd></div>}
      {row.source && <div><dt>来源</dt><dd>{row.source}</dd></div>}
      {row.version && <div><dt>费率版本</dt><dd>{row.version}</dd></div>}
      {row.role && <div><dt>模块</dt><dd>{taskRoleName(row.role)}</dd></div>}
      {row.ok !== undefined && <div><dt>调用结果</dt><dd>{row.ok ? "成功" : "失败"}</dd></div>}
    </dl>
    <div className="split-header">
      <div className="small-note wrap-anywhere">尝试 {row.attempt_id}{row.logical_id && <div>请求 {row.logical_id}</div>}</div>
      {row.logical_id && <Link href={paths.telemetry + "?logical=" + encodeURIComponent(row.logical_id)} className={buttonVariants({ size:"sm",variant:"secondary" })}>查看遥测<ArrowUpRight /></Link>}
    </div>
  </section>;
}

export function BillingLedger({ ledger, logical, onClear }: { ledger: ReturnType<typeof useBillingLedger>; logical: string; onClear: () => void }) {
  const [status, setStatus] = useState("");
  const [provider, setProvider] = useState("");
  const [search, setSearch] = useState("");
  const rows = ledger.data?.rows ?? [];
  const needle = search.trim().toLowerCase();
  const filtered = rows.filter(row => (!logical || row.logical_id === logical) && (!provider || row.provider_id === provider)
    && (!status || row.status === status) && (!needle || [row.provider_id, row.model_id, row.remote_name, row.logical_id, row.attempt_id, row.instance, row.currency].join(" ").toLowerCase().includes(needle)));
  const shownProviders = [...new Set(rows.map(row => row.provider_id).filter(Boolean))];
  const full = !needle && !provider && !status ? ledger.data?.totals : undefined;
  const disabled = ledger.data?.gaps.has("disabled");
  if (ledger.isPending) return <p className="small-note" role="status">正在读取费用明细…</p>;
  const unsupported = ledger.error instanceof ApiError && [404, 501].includes(ledger.error.status);
  return <Card className="billing-ledger">
    <Card.Header className="split-header">
      <div><Card.Title>费用明细</Card.Title><Card.Description>{!full && "当前筛选 " + filtered.length + " 次 · "}已加载 {rows.length} / {ledger.data?.total ?? "—"} 次尝试</Card.Description></div>
      <Button size="sm" variant="secondary" isPending={ledger.isFetching && !ledger.isFetchingNextPage} onPress={() => void ledger.refetch()}><RefreshCw />刷新费用</Button>
    </Card.Header>
    <Card.Content className="stack">
      {ledger.error ? <p role="alert">{unsupported ? "当前 PCS 没有提供计费接口。仍可在「用量与调用」中查看 Token 和耗时。" : "费用读取失败，请刷新后重试。"}</p> : <>
        <CostSummary totals={full ?? summarizeCharges(filtered)} />
        {full && ledger.data?.cache && <CacheSummary cache={ledger.data.cache} />}
        {disabled ? <p role="status">已关闭历史记录，可在<Link href={paths.settings}>系统设置</Link>中调整保留期限。</p> :
          !!ledger.data?.gaps.size && <p role="status">保留的历史记录存在缺口，费用可能不完整。</p>}
        <p className="small-note">{full ? "汇总保留期内" + (logical ? "本次请求的" : "的") + "全部记录，筛选仅作用于已加载的明细。" : "仅汇总已加载且符合筛选的记录。"}
          平台扣款与按调用时费率估算的金额分开统计，每次重试单独记录。</p>
        <div className="billing-filters">
          <SearchField fullWidth value={search} onChange={setSearch}><Label>搜索费用</Label>
            <SearchField.Group><SearchField.SearchIcon/><SearchField.Input placeholder="模型、币种、请求或尝试 ID"/><SearchField.ClearButton/></SearchField.Group>
          </SearchField>
          <Picker label="计费供应商" value={provider} onChange={setProvider} options={[["", "全部供应商"], ...shownProviders.map(id => [id,id] as const)]}/>
          <Picker label="计费状态" value={status} onChange={setStatus} options={[["", "全部状态"], ...Object.entries(chargeNames).map(([k,v]) => [k,v] as const)]}/>
        </div>
        {!!logical && <div className="split-header"><span className="small-note wrap-anywhere">已定位请求 {logical}</span>
          <Button size="sm" variant="secondary" onPress={onClear}>显示全部请求</Button></div>}
        {filtered.length ? <Accordion aria-label="计费记录" key={logical} defaultExpandedKeys={logical ? [filtered[0].attempt_id] : []}>
          {filtered.map(row => <Accordion.Item key={row.attempt_id} id={row.attempt_id}>
            <Accordion.Heading><Accordion.Trigger>
              <span className="billing-entry">
                <time>{dateTime(row.at)}</time>
                <span className="billing-identity"><strong>{row.model_id || row.instance || (row.status === "offline" ? "离线回退" : "未标注模型")}</strong>
                  {row.provider_id && <small>{row.provider_id}</small>}</span>
                <Chip size="sm" variant="soft" color={row.status === "reported" ? "success" : row.status === "estimated" ? "accent" : "default"}><Chip.Label>{chargeNames[row.status]}</Chip.Label></Chip>
                <span className="billing-value">{row.currency && row.amount ? money(row.amount, row.currency) : "—"}</span>
              </span><Accordion.Indicator />
            </Accordion.Trigger></Accordion.Heading>
            <Accordion.Panel><Accordion.Body><AttemptDetails row={row} /></Accordion.Body></Accordion.Panel>
          </Accordion.Item>)}
        </Accordion> : <div className="empty-state"><ReceiptText /><strong>{logical ? "已加载的费用记录中未找到此请求。" : rows.length ? "当前筛选没有匹配的费用记录。" : "尚无计费记录。"}</strong></div>}
        {ledger.hasNextPage && <Button className="self-start" variant="outline" isPending={ledger.isFetchingNextPage} onPress={() => void ledger.fetchNextPage()}>加载更早记录</Button>}
      </>}
    </Card.Content>
  </Card>;
}
