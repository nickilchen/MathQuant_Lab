import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useParams } from 'react-router-dom';
import EChart from '../components/EChart';
import { C, lineOption } from '../components/chartOptions';
import { CtrlGroup, EmptyTip, Loading, MathPanel, MetricGrid, Panel } from '../components/ui';
import { AiAnalyze } from '../components/AiAnalyze';
import { useApp } from '../hooks/AppContext';
import { searchStocks, type StockHit } from '../data/search';
import { getSymbol, MARKET_LABEL, type Market } from '../data/symbols';
import { loadRecent, loadWatchlist } from '../data/watchlist';
import { marketRuleOf } from '../data/marketRules';
import {
  analyzeWaves,
  DEFAULT_WAVE_CONFIG,
  WAVE_RISKS,
  type WaveConfig
} from '../math/waves';

const HOT: StockHit[] = [
  { code: 'sh600519', name: '贵州茅台', market: 'CN', marketLabel: 'A股', secid: '1.600519' },
  { code: 'sh601318', name: '中国平安', market: 'CN', marketLabel: 'A股', secid: '1.601318' },
  { code: 'hk00700', name: '腾讯控股', market: 'HK', marketLabel: '港股' },
  { code: 'usAAPL', name: '苹果', market: 'US', marketLabel: '美股' },
  { code: 'usNVDA', name: '英伟达', market: 'US', marketLabel: '美股' },
  { code: 'jp7203', name: '丰田汽车', market: 'JP', marketLabel: '日股' },
  { code: 'kr005930', name: '三星电子', market: 'KR', marketLabel: '韩股' }
];

const num = (v: string, fallback: number): number => {
  const x = Number(v);
  return Number.isFinite(x) && x > 0 ? x : fallback;
};

const verdictColor = (v: string | undefined): string =>
  v === '上升' || v === '可进场加仓' || v === '突破跟进' ? 'var(--up)'
    : v === '下降' || v === '空头观望' ? 'var(--down)'
      : 'var(--amber)';

/** 还原用户手绘的两种三段波浪：上升（低点/高点同步上移）与下降（高点/低点同步下移） */
function WaveSketch() {
  return (
    <div className="wave-sketch-grid">
      <div className="wave-sketch-card">
        <div className="wave-sketch-title" style={{ color: 'var(--up)' }}>↗ 上升波浪 · 低点上移 + 高点上移</div>
        <svg viewBox="0 0 300 200" className="wave-sketch-svg" role="img" aria-label="上升三段波浪，低点和高点逐级抬高，回调低点为进场加仓点">
          <line x1="14" y1="186" x2="292" y2="186" stroke="var(--axis)" strokeWidth="1" />
          <polyline
            points="18,158 78,78 132,112 190,52 244,86 292,20"
            fill="none" stroke="var(--up)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round"
          />
          {/* 上移低点：进场加仓点 */}
          {[[132, 112], [244, 86]].map(([x, y], i) => (
            <g key={'up-low-' + i}>
              <circle cx={x} cy={y} r="6" fill="var(--up)" stroke="var(--panel)" strokeWidth="2" />
              <text x={x - 6} y={y + 26} fontSize="11" fill="var(--up)" fontWeight="700">进</text>
            </g>
          ))}
          {/* 上移高点 */}
          {[[78, 78], [190, 52]].map(([x, y], i) => (
            <circle key={'up-high-' + i} cx={x} cy={y} r="4" fill="none" stroke="var(--up)" strokeWidth="2" />
          ))}
          <text x="150" y="200" fontSize="11" fill="var(--text-3)">回踩不破前低 → 分批加仓</text>
        </svg>
        <p className="wave-sketch-note">每次回调的低点都比上一次高（HL），高点也一次比一次高（HH）。<b>进场加仓点在回踩低点</b>，破前低即结构失效。</p>
      </div>

      <div className="wave-sketch-card">
        <div className="wave-sketch-title" style={{ color: 'var(--down)' }}>↘ 下降波浪 · 高点下移 + 低点下移</div>
        <svg viewBox="0 0 300 200" className="wave-sketch-svg" role="img" aria-label="下降三段波浪，高点和低点逐级降低，反弹高点为减仓离场点，多头不进场">
          <line x1="14" y1="186" x2="292" y2="186" stroke="var(--axis)" strokeWidth="1" />
          <polyline
            points="18,30 78,104 132,66 190,140 244,104 292,178"
            fill="none" stroke="var(--down)" strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round"
          />
          {/* 下移高点：减仓/离场点 */}
          {[[132, 66], [244, 104]].map(([x, y], i) => (
            <g key={'dn-high-' + i}>
              <circle cx={x} cy={y} r="6" fill="var(--down)" stroke="var(--panel)" strokeWidth="2" />
              <text x={x - 6} y={y - 10} fontSize="11" fill="var(--down)" fontWeight="700">离</text>
            </g>
          ))}
          {/* 下移低点 */}
          {[[78, 104], [190, 140]].map(([x, y], i) => (
            <circle key={'dn-low-' + i} cx={x} cy={y} r="4" fill="none" stroke="var(--down)" strokeWidth="2" />
          ))}
          <text x="150" y="200" fontSize="11" fill="var(--text-3)">反弹不过前高 → 减仓离场（多头不进）</text>
        </svg>
        <p className="wave-sketch-note">每次反弹的高点都比上一次低（LH），低点也一次比一次低（LL）。<b>反弹高点只作减仓/离场</b>，多头不进场。</p>
      </div>
    </div>
  );
}

export default function WavePage() {
  const { klines, ensureKlines, registerStock } = useApp();
  const params = useParams();
  const loc = useLocation();
  const codeParam = (() => {
    const s = (loc.search || '').replace(/^\?/, '');
    for (const part of s.split('&')) {
      const i = part.indexOf('=');
      if (i > 0 && part.slice(0, i) === 'code') return decodeURIComponent(part.slice(i + 1));
    }
    return params.code || '';
  })();

  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<StockHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [showDrop, setShowDrop] = useState(false);
  const [picked, setPicked] = useState<StockHit | null>(null);
  const [cfg, setCfg] = useState<WaveConfig>(DEFAULT_WAVE_CONFIG);
  const debounce = useRef<ReturnType<typeof setTimeout>>();
  const skipSearch = useRef(false);

  useEffect(() => {
    if (debounce.current) clearTimeout(debounce.current);
    if (skipSearch.current) {
      skipSearch.current = false;
      setHits([]);
      setShowDrop(false);
      return;
    }
    if (!query.trim()) {
      setHits([]);
      return;
    }
    setSearching(true);
    debounce.current = setTimeout(async () => {
      const r = await searchStocks(query, 12);
      const groups = new Map<string, StockHit[]>();
      const order: string[] = [];
      for (const h of r) {
        if (!groups.has(h.name)) { groups.set(h.name, []); order.push(h.name); }
        groups.get(h.name)!.push(h);
      }
      setHits(
        order.flatMap((name) => {
          const arr = groups.get(name)!;
          return [...arr.filter((x) => !/^us/i.test(x.code)), ...arr.filter((x) => /^us/i.test(x.code))];
        })
      );
      setSearching(false);
      setShowDrop(true);
    }, 300);
    return () => clearTimeout(debounce.current);
  }, [query]);

  const pick = (hit: StockHit) => {
    registerStock(hit);
    setPicked(hit);
    skipSearch.current = true;
    setQuery(hit.name);
    setHits([]);
    setShowDrop(false);
  };

  useEffect(() => {
    if (!codeParam || picked?.code === codeParam) return;
    const sym = getSymbol(codeParam);
    if (sym) {
      pick({ code: sym.code, name: sym.name, market: sym.market, marketLabel: MARKET_LABEL[sym.market], secid: sym.secid || undefined });
      return;
    }
    const stored = loadWatchlist().find((i) => i.code === codeParam) ?? loadRecent().find((i) => i.code === codeParam);
    if (stored) { pick(stored); return; }
    const prefix = codeParam.slice(0, 2).toLowerCase();
    const market: Market = prefix === 'hk' ? 'HK' : prefix === 'us' ? 'US' : prefix === 'jp' ? 'JP' : prefix === 'kr' ? 'KR' : 'CN';
    pick({ code: codeParam, name: codeParam, market, marketLabel: MARKET_LABEL[market] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codeParam, picked]);

  useEffect(() => {
    if (picked) ensureKlines([picked.code], { allowDemo: false });
  }, [picked, ensureKlines]);

  const st = picked ? klines[picked.code] : undefined;
  const bars = st && !st.loading && !st.failed && st.bars.length >= 40 ? st.bars : null;
  const rule = picked ? marketRuleOf(picked.code) : null;
  const cur = rule?.currency ?? '元';

  const result = useMemo(() => (bars ? analyzeWaves(bars, cfg) : null), [bars, cfg]);

  /* ---------- 价格 + 摆动点 + 进场/离场点标注 ---------- */
  const priceChart = useMemo(() => {
    if (!bars || !result) return null;
    const n = Math.min(180, bars.length);
    const start = bars.length - n;
    const seg = bars.slice(start);
    const labels = seg.map((b) => b.date.slice(5));
    const opt = lineOption(labels, [{ name: '收盘', data: seg.map((b) => b.close), color: C.accent, lineWidth: 2 }], { yName: cur });
    const yAxis = opt.yAxis as unknown as { scale?: boolean } | { scale?: boolean }[];
    if (yAxis && !Array.isArray(yAxis)) yAxis.scale = true;

    const inWin = (idx: number) => idx >= start && idx < bars.length;
    const mk = (name: string, idx: number, price: number, symbol: string, size: number, color: string) => ({
      name,
      coord: [labels[idx - start], price],
      symbol,
      symbolSize: size,
      symbolRotate: name.startsWith('高') ? 180 : 0,
      itemStyle: { color }
    });

    const pointData = [
      ...result.pivots.filter((p) => inWin(p.idx)).map((p) =>
        mk((p.type === 'high' ? '高 ' : '低 ') + p.price.toFixed(2), p.idx, p.price,
          p.type === 'high' ? 'triangle' : 'triangle', 10, p.type === 'high' ? C.up : C.down)),
      ...result.entries.filter((e) => inWin(e.pivot.idx)).map((e) =>
        mk((e.kind === '进场加仓' ? '加 ' : '离 ') + e.pivot.price.toFixed(2), e.pivot.idx, e.pivot.price,
          'diamond', 15, e.kind === '进场加仓' ? C.amber : C.purple))
    ];

    const first = (opt.series as unknown as { markPoint?: unknown }[])[0];
    first.markPoint = {
      symbolSize: 10,
      label: { show: true, position: 'top', fontSize: 10, color: C.text, formatter: '{b}' },
      data: pointData
    };
    return opt;
  }, [bars, result, cur]);

  const vColor = verdictColor(result?.structure);

  return (
    <div>
      <div className="page-title-row">
        <h2>🌊 三段波浪 · 结构辨识</h2>
        <span className="en">Three-Wave Structure · Entry Points</span>
      </div>
      <p className="page-lead">
        按图画法识别两种三段波浪：<b>上升</b>＝低点上移（HL）+ 高点上移（HH），<b>进场加仓点在回踩低点</b>；
        <b>下降</b>＝高点下移（LH）+ 低点下移（LL），<b>反弹高点只作减仓/离场，多头不进场</b>。
        用 ZigZag 摆动点客观识别拐点，避开「看起来像波浪」的主观误判。覆盖 <b>A股 / 港股 / 美股 / 日股 / 韩股</b>。
      </p>

      <Panel title="🖼️ 图形释义（进场点标注）" icon="🖼️" desc="还原手绘图：上为上升波浪、下为下降波浪；圆点为进/离场位置">
        <WaveSketch />
      </Panel>

      <div className="control-bar" style={{ alignItems: 'flex-start', flexWrap: 'wrap', gap: 12 }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 260 }}>
          <input
            value={query}
            onChange={(e) => { skipSearch.current = false; setQuery(e.target.value); }}
            onFocus={() => hits.length > 0 && setShowDrop(true)}
            onBlur={() => setTimeout(() => setShowDrop(false), 200)}
            placeholder="输入名称或代码（A股 / 港股 / 美股 / 日股 / 韩股），如：茅台 / 00700 / AAPL"
            style={{ width: '100%', border: '1px solid var(--border-strong)', borderRadius: 8, padding: '9px 12px', fontSize: 13.5, outline: 'none', background: 'var(--panel-2)', color: 'var(--text)' }}
          />
          {searching && <span style={{ position: 'absolute', right: 12, top: 10, fontSize: 12, color: 'var(--text-3)' }}>搜索中…</span>}
          {showDrop && hits.length > 0 && (
            <div className="search-pop">
              {hits.map((h) => (
                <div key={h.code} className="search-item" onMouseDown={() => pick(h)}>
                  <span className="badge info">{h.marketLabel}</span>
                  <b>{h.name}</b>
                  <span className="code">{h.code}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        <CtrlGroup label="热门">
          {HOT.map((h) => (
            <button key={h.code} type="button" className="chip-toggle" onClick={() => pick(h)}>{h.name}</button>
          ))}
        </CtrlGroup>
      </div>

      <div className="panel" style={{ marginTop: 12 }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, alignItems: 'center' }}>
          <label className="t0-field">回看日<input type="number" value={cfg.lookback} onChange={(e) => setCfg((c) => ({ ...c, lookback: num(e.target.value, c.lookback) }))} /></label>
          <label className="t0-field">反转阈值%<input type="number" step="0.5" value={cfg.pivotPct} onChange={(e) => setCfg((c) => ({ ...c, pivotPct: num(e.target.value, c.pivotPct) }))} /></label>
          <label className="t0-field">进场容差%<input type="number" step="0.5" value={cfg.zonePct} onChange={(e) => setCfg((c) => ({ ...c, zonePct: num(e.target.value, c.zonePct) }))} /></label>
          <label className="t0-field">止损缓冲%<input type="number" step="0.5" value={cfg.stopPct} onChange={(e) => setCfg((c) => ({ ...c, stopPct: num(e.target.value, c.stopPct) }))} /></label>
          {rule && (
            <span className="inst-hint" style={{ flexBasis: '100%' }}>
              交易制度：<b>{rule.label}</b> · {rule.settlement} · {rule.priceLimit} · 每手 {rule.lotSize} 股。{rule.note}
            </span>
          )}
        </div>
      </div>

      {!picked && <EmptyTip text="搜索或点击上方热门标的，开始三段波浪分析" />}
      {picked && st?.loading && <Loading text={`正在拉取 ${picked.name} 日 K…`} />}
      {picked && st?.failed && (
        <div className="panel notice">
          <div className="panel-title">⚠️ 日 K 暂不可达</div>
          <div className="panel-desc">没有历史 K 线就识别不出摆动高低点与三段波浪。本站不用模拟数据冒充真实行情。</div>
        </div>
      )}
      {picked && !st?.loading && !st?.failed && !bars && (
        <div className="panel notice">
          <div className="panel-title">⚠️ 日 K 不足 40 根</div>
          <div className="panel-desc">波浪识别至少需要 40 根日 K，请把顶部回看周期调大后重试。</div>
        </div>
      )}

      {result && (
        <>
          <div className="panel" style={{ borderWidth: 2, borderColor: vColor, background: `color-mix(in srgb, ${vColor} 8%, var(--panel))` }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 22, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 30, fontWeight: 900, color: vColor, whiteSpace: 'nowrap' }}>{result.structure}</div>
              <div>
                <div style={{ fontSize: 20, fontWeight: 800 }}>{result.verdict} · 现价 {result.close.toFixed(2)} {cur}</div>
                <div style={{ fontSize: 12.5, color: 'var(--text-2)', marginTop: 3 }}>
                  低点 {result.lowTrend} · 高点 {result.highTrend} · {result.pivots.length} 个摆动点 / {result.legs.length} 段波浪
                </div>
              </div>
              <div style={{ flex: 1, minWidth: 240, fontSize: 13, color: 'var(--text-2)' }}>{result.verdictNote}</div>
            </div>
          </div>

          <Panel title="🎯 进场 / 加仓 / 离场点" icon="🎯" desc="上升结构标回调低点为进场加仓；下降结构标反弹高点为减仓离场，并写明多头不进场">
            {result.entries.length === 0 ? (
              <div className="ai-analyze-empty">当前结构（{result.structure}）不成立趋势进场条件，不给出进/离场点位。</div>
            ) : (
              <>
                <div className="tbl-wrap">
                  <table className="tbl">
                    <thead>
                      <tr>
                        <th>摆动点</th><th>类型</th><th>点位</th><th>进场/离场区</th><th>失效位</th><th>目标</th><th>现价状态</th>
                      </tr>
                    </thead>
                    <tbody>
                      {result.entries.map((e, i) => (
                        <tr key={i} style={{ opacity: e.active ? 1 : 0.82 }}>
                          <td>{e.pivot.date.slice(5)}</td>
                          <td>
                            <span className={`badge ${e.kind === '进场加仓' ? 'info' : 'warn'}`}>{e.kind}</span>
                          </td>
                          <td className="num"><b>{e.pivot.price.toFixed(2)}</b></td>
                          <td className="num">{e.zoneLow.toFixed(2)} ~ {e.zoneHigh.toFixed(2)}</td>
                          <td className="num" style={{ color: 'var(--down)' }}>{e.stop.toFixed(2)}</td>
                          <td className="num" style={{ color: 'var(--up)' }}>{e.target.toFixed(2)}</td>
                          <td>{e.active ? <span className="badge info">现价在区内</span> : <span style={{ color: 'var(--text-3)' }}>等待</span>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="news-brief" style={{ marginTop: 10 }}>
                  {result.entries.map((e, i) => <p key={i}><span className="nb-dot" />{e.note}</p>)}
                </div>
              </>
            )}
          </Panel>

          {priceChart && (
            <Panel title="📈 价格 · 摆动点 · 进场标注" icon="📈" desc="红三角=摆动高点，绿三角=摆动低点，琥珀菱形=进场加仓，紫菱形=减仓离场">
              <EChart option={priceChart} height={380} />
            </Panel>
          )}

          <Panel title="🔢 摆动点与波浪段" icon="🔢" desc="ZigZag 客观识别的拐点，以及最近三段波浪的方向与幅度">
            <div className="tbl-wrap">
              <table className="tbl">
                <thead>
                  <tr><th>段</th><th>起点</th><th>终点</th><th>方向</th><th>幅度</th></tr>
                </thead>
                <tbody>
                  {result.legs.slice(-6).map((l, i) => (
                    <tr key={i}>
                      <td>第 {i + 1} 段</td>
                      <td>{l.from.date.slice(5)} {l.from.type === 'high' ? '高' : '低'} {l.from.price.toFixed(2)}</td>
                      <td>{l.to.date.slice(5)} {l.to.type === 'high' ? '高' : '低'} {l.to.price.toFixed(2)}</td>
                      <td style={{ color: l.direction === 'up' ? 'var(--up)' : 'var(--down)' }}>{l.direction === 'up' ? '↑ 上升' : '↓ 下降'}</td>
                      <td className="num">{l.changePct > 0 ? '+' : ''}{l.changePct.toFixed(2)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Panel>

          <Panel title="📋 判定依据" icon="📋" desc="结构如何识别、进场点如何计算，全部写清楚，不做黑箱">
            <div className="news-brief">
              {result.lines.map((l, i) => <p key={i}><span className="nb-dot" />{l}</p>)}
            </div>
            <MetricGrid items={result.facts.map((f) => ({ label: f.label, value: f.value, tone: f.tone }))} />
          </Panel>

          <Panel title="🤖 AI 指标解读" icon="🤖" desc="把本页波浪结构与进场计划交给 AI 解读，只读不改任何设置">
            <AiAnalyze
              module="三段波浪结构辨识"
              symbol={picked?.name}
              note="波浪是事后识别、最后一笔可能重绘；进场点必须配失效位止损，本页不预测涨跌。"
              facts={[
                { label: '结构 / 判定', value: result.structure + ' / ' + result.verdict },
                { label: '现价', value: result.close.toFixed(2) + ' ' + cur },
                { label: '低点序列', value: result.lows.map((p) => p.price.toFixed(2)).join(' → ') + '（' + result.lowTrend + '）' },
                { label: '高点序列', value: result.highs.map((p) => p.price.toFixed(2)).join(' → ') + '（' + result.highTrend + '）' },
                { label: '摆动点 / 段数', value: result.pivots.length + ' / ' + result.legs.length },
                ...result.entries.map((e, i) => ({ label: '第' + (i + 1) + '点位（' + e.kind + '）', value: e.pivot.price.toFixed(2) + ' · 区 ' + e.zoneLow.toFixed(2) + '~' + e.zoneHigh.toFixed(2) + ' · 止损 ' + e.stop.toFixed(2) + ' · 目标 ' + e.target.toFixed(2) }))
              ]}
            />
          </Panel>

          <Panel title="📐 数学原理" icon="📐">
            <MathPanel>
              <p><b>1. ZigZag 摆动点</b>：从局部极值出发，只有当价格从当前高点回落超过阈值 θ（或从当前低点反弹超过 θ）才确认一个拐点；高低点交替出现，同一类连续拐点只保留更极端者。</p>
              <p><b>2. 结构判定</b>：取最近 3 个摆动低点 L₁&lt;L₂&lt;L₃ 与高点 H₁&lt;H₂&lt;H₃。若低点、高点都逐级上移 → 上升（HL+HH）；都逐级下移 → 下降（LH+LL）；方向矛盾 → 震荡，不给趋势进场点。</p>
              <p><b>3. 进场加仓点</b>（上升）：每个「回踩不破前低」的上移低点为分批进/加区，区间 = L×(1±容差)，失效位 = min(前低, 本低)×(1−止损缓冲)，目标 = 下一个前高。</p>
              <p><b>4. 减仓离场点</b>（下降）：反弹不过前高的下移高点为减仓/离场区，失效位 = max(前高, 本高)×(1+止损缓冲)，目标 = 下一个低点；多头不进场。</p>
              <p><b>5. 事后识别的代价</b>：拐点要等反向走够 θ 才确认，因此最后一个点可能重绘；θ 越小越敏感（噪音多），越大越滞后（确认晚）。</p>
            </MathPanel>
          </Panel>
        </>
      )}

      <Panel title="⚠️ 使用边界（务必先读）" icon="⚠️">
        <div style={{ fontSize: 13, lineHeight: 2.1, color: 'var(--text-2)' }}>
          <p style={{ margin: '0 0 8px', color: 'var(--down)', fontWeight: 700 }}>五条必读风险：</p>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {WAVE_RISKS.map((r, i) => <li key={i}>{r}</li>)}
          </ul>
          <p style={{ margin: '10px 0 0' }}>
            <b>核心纪律</b>：上升波浪只在「回踩不破前低」时加仓，破位整体离场；下降波浪多头不进场，反弹高点只作减仓/离场。
            所有点位是计划价，不保证成交；涨跌停与 T+1 可能导致买不到或卖不掉。本站所有模型仅供学习研究，不构成投资建议。
          </p>
        </div>
      </Panel>
    </div>
  );
}
