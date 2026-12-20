/* Static markup for the replay screen. mountTrainer() wires it up.
   Laid out like a professional charting terminal: a toolbar across the top, drawing tools down
   the left, the chart with its replay bar, a widget rail on the right and the account manager
   along the bottom. Icons are drawn here (24px grid, 1px strokes). */
const I = {
  menu: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M7 9.5h14M7 14h14M7 18.5h14"/></svg>',
  search: '<svg viewBox="0 0 18 18" aria-hidden="true"><circle cx="7.5" cy="7.5" r="5"/><path d="M11.2 11.2 15.5 15.5"/></svg>',
  caret: '<svg viewBox="0 0 10 10" aria-hidden="true" class="caret"><path d="M2 3.5 5 6.5 8 3.5"/></svg>',
  candles: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M10 6v4M10 18v4M18 5v5M18 17v5"/><rect x="7.5" y="10" width="5" height="8" rx=".5"/><rect x="15.5" y="10" width="5" height="7" rx=".5" class="fill"/></svg>',
  fx: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M11.5 20c1.6 0 2.1-1.4 2.4-3l1.3-7c.3-1.6.9-3 2.6-3M10.5 12h6.5"/><path d="M17 15.5l4 5M21 15.5l-4 5"/></svg>',
  replay: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M8 9v5h5"/><path d="M8.6 13.6A6.5 6.5 0 1 1 9.7 18.5"/><path d="M14 10.5V14l2.5 1.6"/></svg>',
  dice: '<svg viewBox="0 0 28 28" aria-hidden="true"><rect x="7" y="7" width="14" height="14" rx="3"/><circle cx="11" cy="11" r=".9" class="fill"/><circle cx="17" cy="17" r=".9" class="fill"/><circle cx="14" cy="14" r=".9" class="fill"/><circle cx="17" cy="11" r=".9" class="fill"/><circle cx="11" cy="17" r=".9" class="fill"/></svg>',
  gear: '<svg viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="2.8"/><path d="M14 6.5v2.2M14 19.3v2.2M6.5 14h2.2M19.3 14h2.2M8.7 8.7l1.6 1.6M17.7 17.7l1.6 1.6M8.7 19.3l1.6-1.6M17.7 10.3l1.6-1.6"/></svg>',
  full: '<svg viewBox="0 0 28 28" aria-hidden="true" class="ic-enter"><path d="M7 11.5V7h4.5M16.5 7H21v4.5M21 16.5V21h-4.5M11.5 21H7v-4.5"/></svg><svg viewBox="0 0 28 28" aria-hidden="true" class="ic-exit"><path d="M11.5 7v4.5H7M21 11.5h-4.5V7M16.5 21v-4.5H21M7 16.5h4.5V21"/></svg>',
  cross: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M14 6v16M6 14h16"/></svg>',
  trend: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M8.5 19.5l11-11"/><circle cx="7.5" cy="20.5" r="1.6"/><circle cx="20.5" cy="7.5" r="1.6"/></svg>',
  ray: '<svg viewBox="0 0 28 28" aria-hidden="true"><circle cx="8" cy="14" r="1.6"/><path d="M9.6 14H23"/></svg>',
  hline: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M4 14h20"/><circle cx="14" cy="14" r="1.6" class="fill"/></svg>',
  vline: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M14 4v20"/><circle cx="14" cy="14" r="1.6" class="fill"/></svg>',
  rect: '<svg viewBox="0 0 28 28" aria-hidden="true"><rect x="7.5" y="9.5" width="13" height="9"/><circle cx="7.5" cy="9.5" r="1.4" class="fill"/><circle cx="20.5" cy="18.5" r="1.4" class="fill"/></svg>',
  fib: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M5 7.5h18M5 12h18M5 16h18M5 20.5h18"/><circle cx="8" cy="20.5" r="1.4" class="fill"/><circle cx="20" cy="7.5" r="1.4" class="fill"/></svg>',
  long: '<svg viewBox="0 0 28 28" aria-hidden="true"><rect x="7" y="6.5" width="14" height="8" class="up"/><rect x="7" y="14.5" width="14" height="6" class="down"/><path d="M7 14.5h14"/></svg>',
  short: '<svg viewBox="0 0 28 28" aria-hidden="true"><rect x="7" y="7.5" width="14" height="6" class="down"/><rect x="7" y="13.5" width="14" height="8" class="up"/><path d="M7 13.5h14"/></svg>',
  measure: '<svg viewBox="0 0 28 28" aria-hidden="true"><rect x="6.5" y="8.5" width="15" height="11" rx="1"/><path d="M14 11v6M12 12.5l2-1.5 2 1.5M12 15.5l2 1.5 2-1.5"/></svg>',
  text: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M8 8h12M14 8v13M11.5 21h5"/></svg>',
  magnet: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M9 8v6.5a5 5 0 0 0 10 0V8"/><path d="M9 11.5h3M16 11.5h3"/><path d="M12 8v6.5a2 2 0 0 0 4 0V8"/></svg>',
  eye: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M5 14s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6z"/><circle cx="14" cy="14" r="2.6"/></svg>',
  trash: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M8 9.5h12M11.5 9.5V7.5h5v2M9.5 9.5l.8 11h7.4l.8-11M12.5 12.5v5.5M15.5 12.5v5.5"/></svg>',
  play: '<svg viewBox="0 0 28 28" aria-hidden="true" class="ic-play"><path d="M10 7.5v13l10.5-6.5z" class="fill"/></svg><svg viewBox="0 0 28 28" aria-hidden="true" class="ic-pause"><rect x="9" y="7.5" width="3.2" height="13" rx=".8" class="fill"/><rect x="15.8" y="7.5" width="3.2" height="13" rx=".8" class="fill"/></svg>',
  forward: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M8 8v12l8.5-6z" class="fill"/><path d="M19.5 8v12"/></svg>',
  jump: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M6.5 14h11M14 10l4 4-4 4"/><path d="M21.5 8v12"/></svg>',
  stop: '<svg viewBox="0 0 28 28" aria-hidden="true"><rect x="9" y="9" width="10" height="10" rx="1.5" class="fill"/></svg>',
  restart: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M8.5 8.5v5h5"/><path d="M9 13.2a6 6 0 1 1 1.2 4.8"/></svg>',
  order: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M7.5 18.5l4-4 3 3 6-7"/><path d="M17 10.5h3.5V14"/><path d="M6 22h16"/></svg>',
  gex: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M6 7h6M6 10.5h11M6 14h15M6 17.5h9M6 21h4"/></svg>',
  shield: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M14 5.5l7 2.5v5.5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V8z"/><path d="M10.8 14l2.3 2.3 4.2-4.6"/></svg>',
  coach: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M7 8.5h14v9H13l-4 3.5v-3.5H7z"/><path d="M10.5 12h7M10.5 14.8h4.5"/></svg>',
  book: '<svg viewBox="0 0 28 28" aria-hidden="true"><path d="M7 8c2.5-1 5-1 7 .5 2-1.5 4.5-1.5 7-.5v12c-2.5-1-5-1-7 .5-2-1.5-4.5-1.5-7-.5z"/><path d="M14 8.5v12"/></svg>',
  close: '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M5 5l8 8M13 5l-8 8"/></svg>',
  minimize: '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M5 7l4 4 4-4"/></svg>',
  maximize: '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M5 11l4-4 4 4"/></svg>',
  pick: '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M9 2v4M9 12v4M2 9h4M12 9h4"/><circle cx="9" cy="9" r="2"/></svg>',
  chevrons: '<svg viewBox="0 0 18 18" aria-hidden="true"><path d="M4.5 5l4 4-4 4M9.5 5l4 4-4 4"/></svg>',
  keyboard: '<svg viewBox="0 0 28 28" aria-hidden="true"><rect x="5.5" y="9" width="17" height="11" rx="1.5"/><path d="M8.5 12.5h1M12 12.5h1M15.5 12.5h1M19 12.5h.5M9.5 16.5h9"/></svg>',
  data: '<svg viewBox="0 0 28 28" aria-hidden="true"><ellipse cx="14" cy="8.5" rx="6.5" ry="2.5"/><path d="M7.5 8.5v11c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5v-11M7.5 14c0 1.4 2.9 2.5 6.5 2.5s6.5-1.1 6.5-2.5"/></svg>'
};

const tool = (id: string, icon: string, label: string, key?: string) =>
  `<button type="button" data-tool="${id}" aria-pressed="false" aria-label="${label}" data-tip="${label}${key ? ' · ' + key : ''}">${icon}</button>`;
const railBtn = (id: string, icon: string, label: string) =>
  `<button type="button" data-panel="${id}" aria-pressed="false" aria-label="${label}" data-tip="${label}" data-tip-side="left">${icon}</button>`;

export const TRAINER_MARKUP = String.raw`<div class="tv" id="trainer" data-tv="dark">
  <header class="tv-header" id="tvHeader">
    <button type="button" class="hbtn icon" id="btnMenu" aria-label="Menu" aria-haspopup="menu" aria-expanded="false" data-tip="Menu">${I.menu}</button>
    <span class="hsep"></span>
    <button type="button" class="hbtn symbol" id="btnSymbol" aria-haspopup="dialog" aria-expanded="false" data-tip="Symbol">${I.search}<b id="symText">MNQ1!</b></button>
    <span class="hsep"></span>
    <div class="intervals" role="group" aria-label="Interval" id="tfGroup">
      <button type="button" class="hbtn" data-tf="1">1m</button>
      <button type="button" class="hbtn" data-tf="5">5m</button>
      <button type="button" class="hbtn" data-tf="15">15m</button>
      <button type="button" class="hbtn" data-tf="60">1h</button>
      <button type="button" class="hbtn caret-btn" id="btnTfMore" aria-label="More intervals" aria-haspopup="menu" aria-expanded="false">${I.caret}</button>
    </div>
    <span class="hsep"></span>
    <button type="button" class="hbtn icon" id="btnChartType" aria-label="Chart type" aria-haspopup="menu" aria-expanded="false" data-tip="Chart type">${I.candles}</button>
    <span class="hsep"></span>
    <button type="button" class="hbtn" id="btnIndicators" aria-haspopup="dialog" aria-expanded="false" data-tip="Indicators">${I.fx}<span class="wide-only">Indicators</span></button>
    <span class="hsep"></span>
    <button type="button" class="hbtn replay-btn" id="btnReplay" aria-haspopup="dialog" aria-expanded="false" data-tip="Replay day and start time">${I.replay}<span id="replayLabel">Replay</span>${I.caret}</button>
    <button type="button" class="hbtn icon" id="btnRandom" aria-label="Random day" data-tip="Random day">${I.dice}</button>
    <span class="hspacer"></span>
    <button type="button" class="hbtn eval-badge" id="evalBadge" hidden data-tip="Evaluation account"></button>
    <button type="button" class="hbtn data-btn" id="btnData" aria-haspopup="dialog" aria-expanded="false" data-tip="Market data"><i class="dot" id="dataDot"></i><span id="dataLabel">Sample data</span></button>
    <span class="hsep"></span>
    <button type="button" class="hbtn icon" id="btnSettings" aria-label="Settings" aria-haspopup="dialog" aria-expanded="false" data-tip="Settings">${I.gear}</button>
    <button type="button" class="hbtn icon" id="btnFull" aria-pressed="false" aria-label="Fullscreen" data-tip="Fullscreen · Shift+F">${I.full}</button>
    <button type="button" class="hbtn trade-btn" id="btnTrade" data-tip="Order panel · Shift+T">Trade</button>
  </header>

  <div class="tv-body" id="tvBody">
    <nav class="tv-tools" aria-label="Drawing tools" id="tools">
      ${tool('cursor', I.cross, 'Cross')}
      <hr>
      ${tool('trend', I.trend, 'Trend line', 'Alt+T')}
      ${tool('ray', I.ray, 'Horizontal ray', 'Alt+J')}
      ${tool('hline', I.hline, 'Horizontal line', 'Alt+H')}
      ${tool('vline', I.vline, 'Vertical line', 'Alt+V')}
      <hr>
      ${tool('fib', I.fib, 'Fib retracement', 'Alt+F')}
      ${tool('rect', I.rect, 'Rectangle', 'Alt+Shift+R')}
      <hr>
      ${tool('long', I.long, 'Long position', 'Alt+L')}
      ${tool('short', I.short, 'Short position', 'Alt+S')}
      ${tool('measure', I.measure, 'Price range', 'Shift+drag')}
      ${tool('text', I.text, 'Text')}
      <hr>
      <button type="button" id="btnMagnet" aria-pressed="true" aria-label="Magnet" data-tip="Magnet: snap to open, high, low, close">${I.magnet}</button>
      <button type="button" id="btnHideDraw" aria-pressed="false" aria-label="Hide drawings" data-tip="Hide all drawings">${I.eye}</button>
      <button type="button" id="btnClearDraw" aria-label="Remove drawings" data-tip="Remove all drawings">${I.trash}</button>
    </nav>

    <section class="tv-center" id="tvCenter">
      <div class="tv-chart" id="chartWrap">
        <div id="chart" aria-label="Price chart"></div>
        <div class="legend" id="legend" aria-live="off"></div>
        <div class="quick-trade" id="quickTrade" hidden>
          <button type="button" class="qt-sell" data-qt="sell" aria-label="Sell at the bid"><b id="qtBid">—</b><span>SELL</span></button>
          <span class="qt-mid"><input id="qtQty" type="text" inputmode="numeric" aria-label="Quantity" value="1"><span id="qtSpread">0.25</span></span>
          <button type="button" class="qt-buy" data-qt="buy" aria-label="Buy at the ask"><b id="qtAsk">—</b><span>BUY</span></button>
        </div>
        <div class="draw-bar" id="drawActions" hidden></div>
        <div class="text-edit" id="textEdit" hidden><input id="textInput" type="text" maxlength="80" aria-label="Text"></div>
        <div class="ctx-menu" id="ctxMenu" role="menu" hidden></div>
        <div class="drop-hint" id="dropHint" hidden>Drop a CSV of bars to replay it</div>
        <div class="chart-empty" id="chartEmpty">Loading the replay…</div>
        <div class="ict-panel" id="ictPanel" hidden></div>
        <div class="scale-btns" id="scaleBtns">
          <button type="button" data-scale="pct" aria-pressed="false" data-tip="Percent scale">%</button>
          <button type="button" data-scale="log" aria-pressed="false" data-tip="Log scale">log</button>
          <button type="button" data-scale="auto" aria-pressed="true" data-tip="Auto (fits data to screen)">auto</button>
        </div>
        <button type="button" class="scroll-rt" id="btnScrollRt" hidden aria-label="Scroll to the latest bar" data-tip="Scroll to the latest bar">${I.chevrons}</button>

        <div class="replay-bar" id="replayBar" role="toolbar" aria-label="Replay controls">
          <button type="button" class="rb" id="btnRestart" aria-label="Restart the day" data-tip="Restart the day">${I.restart}</button>
          <span class="rsep"></span>
          <button type="button" class="rb play" id="btnPlay" aria-label="Play" data-tip="Play · Space">${I.play}</button>
          <button type="button" class="rb" id="btnStep" aria-label="Forward one bar" data-tip="Forward · →">${I.forward}</button>
          <button type="button" class="rb speed" id="btnSpeed" aria-haspopup="menu" aria-expanded="false" data-tip="Replay speed"><span id="speedText">10x</span>${I.caret}</button>
          <span class="rsep"></span>
          <button type="button" class="rb jump" id="btnJump" aria-haspopup="menu" aria-expanded="false" data-tip="Jump forward to a time">${I.jump}<span class="wide-only">Jump to</span></button>
          <span class="rsep"></span>
          <div class="clock" id="clock"><b id="clockTime">--:--:--</b><span id="clockDate"></span></div>
          <div class="strip" id="strip" role="slider" aria-label="Session progress. Click ahead to skip forward." aria-valuemin="0" aria-valuemax="1380" aria-valuenow="0" tabindex="-1">
            <div class="strip-track" id="stripTrack"></div><div class="strip-fill" id="stripFill"></div><div class="strip-marks" id="stripMarks"></div><div class="strip-cursor" id="stripCursor"></div><div class="strip-hover" id="stripHover" hidden></div>
          </div>
          <span class="rsep"></span>
          <button type="button" class="rb end" id="btnEnd" aria-label="Finish the session" data-tip="Finish the session and review">${I.stop}</button>
        </div>
      </div>

      <section class="tv-bottom" id="bottom">
        <div class="splitter" id="splitBottom" role="separator" aria-orientation="horizontal" aria-label="Resize the account manager" tabindex="0"></div>
        <div class="acct-head">
          <button type="button" class="acct-name" id="acctName" aria-haspopup="dialog" aria-expanded="false" data-tip="Account">Paper trading</button>
          <div class="acct-sum" id="acctSummary"></div>
          <div class="acct-ctl">
            <button type="button" class="hbtn icon small" id="btnBottom" aria-expanded="true" aria-label="Collapse the account manager" data-tip="Collapse">${I.minimize}</button>
          </div>
        </div>
        <div class="tabs" role="tablist" aria-label="Account" id="tabs">
          <button type="button" role="tab" data-tab="positions" aria-selected="true">Positions<span class="count" id="cntPos">0</span></button>
          <button type="button" role="tab" data-tab="orders" aria-selected="false">Orders<span class="count" id="cntOrders">0</span></button>
          <button type="button" role="tab" data-tab="trades" aria-selected="false">History<span class="count" id="cntTrades">0</span></button>
          <button type="button" role="tab" data-tab="eval" aria-selected="false">Evaluation</button>
          <button type="button" role="tab" data-tab="stats" aria-selected="false">Session stats</button>
          <button type="button" role="tab" data-tab="journal" aria-selected="false">Journal<span class="count" id="cntJournal"></span></button>
        </div>
        <div class="panel" id="panel-positions" role="tabpanel"></div>
        <div class="panel" id="panel-orders" role="tabpanel" hidden></div>
        <div class="panel" id="panel-trades" role="tabpanel" hidden></div>
        <div class="panel" id="panel-eval" role="tabpanel" hidden></div>
        <div class="panel" id="panel-stats" role="tabpanel" hidden></div>
        <div class="panel" id="panel-journal" role="tabpanel" hidden></div>
      </section>
    </section>

    <aside class="tv-widget" id="sidePanel" aria-label="Side panel">
      <section class="widget" id="w-order" data-w="order">
        <header class="w-head"><span class="w-title" id="ticketSym">MNQ1!</span><span class="w-sub" id="instSpec"></span><button type="button" class="hbtn icon small" data-close="1" aria-label="Close">${I.close}</button></header>
        <div class="w-body" id="ticketCard">
          <div class="side-tabs" id="sideTabs">
            <button type="button" class="st-sell" data-side="-1" aria-pressed="false"><span>Sell</span><b id="tkBid">—</b></button>
            <span class="st-spread" id="tkSpread">—</span>
            <button type="button" class="st-buy" data-side="1" aria-pressed="true"><span>Buy</span><b id="tkAsk">—</b></button>
          </div>
          <div class="type-tabs" role="group" aria-label="Order type" id="typeGroup">
            <button type="button" data-type="market" aria-pressed="true">Market</button>
            <button type="button" data-type="limit" aria-pressed="false">Limit</button>
            <button type="button" data-type="stop" aria-pressed="false">Stop</button>
          </div>
          <div class="frow" id="priceCtl" hidden>
            <label for="priceIn">Price</label>
            <div class="stepper"><input id="priceIn" type="text" inputmode="decimal" autocomplete="off"><button type="button" data-step="price:-0.25" aria-label="Lower">−</button><button type="button" data-step="price:0.25" aria-label="Higher">+</button></div>
            <button type="button" class="hbtn icon small" id="btnPickPrice" aria-pressed="false" aria-label="Pick the price on the chart" data-tip="Pick the price on the chart">${I.pick}</button>
          </div>
          <div class="frow">
            <label for="qtyIn">Quantity</label>
            <div class="stepper"><input id="qtyIn" type="text" inputmode="numeric" autocomplete="off"><button type="button" data-step="qty:-1" aria-label="Fewer">−</button><button type="button" data-step="qty:1" aria-label="More">+</button></div>
            <span class="unit">contracts</span>
          </div>
          <div class="bracket-box">
            <div class="frow"><label class="chk"><input type="checkbox" id="tpOn"> Take profit</label>
              <div class="stepper"><input id="tpIn" type="text" inputmode="decimal" autocomplete="off"><button type="button" data-step="tp:-1" aria-label="Closer">−</button><button type="button" data-step="tp:1" aria-label="Further">+</button></div><span class="unit" id="tpUsd">pts</span></div>
            <div class="frow"><label class="chk"><input type="checkbox" id="slOn"> Stop loss</label>
              <div class="stepper"><input id="slIn" type="text" inputmode="decimal" autocomplete="off"><button type="button" data-step="sl:-1" aria-label="Closer">−</button><button type="button" data-step="sl:1" aria-label="Further">+</button></div><span class="unit" id="slUsd">pts</span></div>
          </div>
          <div class="risk-line" id="riskLine"></div>
          <button type="button" class="submit buy" id="btnSubmit"><b id="submitMain">Buy</b><span id="submitSub"></span></button>
          <div class="order-info" id="orderInfo"></div>
          <div class="pos-box" id="posBox"></div>
          <div class="lesson" id="lessonCard" hidden></div>
        </div>
      </section>
      <section class="widget" id="w-gex" data-w="gex" hidden>
        <header class="w-head"><span class="w-title">GEX levels</span><span class="w-sub" id="gexSub"></span><button type="button" class="hbtn icon small" data-close="1" aria-label="Close">${I.close}</button></header>
        <div class="w-body" id="gexBody"></div>
      </section>
      <section class="widget" id="w-eval" data-w="eval" hidden>
        <header class="w-head"><span class="w-title">Account</span><span class="w-sub" id="evalSub"></span><button type="button" class="hbtn icon small" data-close="1" aria-label="Close">${I.close}</button></header>
        <div class="w-body" id="evalBody"></div>
      </section>
      <section class="widget" id="w-coach" data-w="coach" hidden>
        <header class="w-head"><span class="w-title">Coach</span><span class="w-sub" id="coachSub">notes on each trade</span><button type="button" class="hbtn icon small" data-close="1" aria-label="Close">${I.close}</button></header>
        <div class="w-body" id="coachBody"></div>
      </section>
    </aside>
    <nav class="tv-rail" id="rail" aria-label="Panels">
      ${railBtn('order', I.order, 'Order panel')}
      ${railBtn('gex', I.gex, 'GEX levels')}
      ${railBtn('eval', I.shield, 'Account and evaluation')}
      ${railBtn('coach', I.coach, 'Coach')}
      <span class="rail-gap"></span>
      <button type="button" id="btnHelp" aria-label="Keyboard shortcuts" aria-haspopup="dialog" aria-expanded="false" data-tip="Keyboard shortcuts" data-tip-side="left">${I.keyboard}</button>
    </nav>
  </div>

  <div class="tv-pop menu-pop" id="popMenu" role="menu" hidden></div>
  <div class="tv-pop" id="popSymbol" role="dialog" aria-label="Symbol" hidden></div>
  <div class="tv-pop menu-pop" id="popTf" role="menu" hidden></div>
  <div class="tv-pop menu-pop" id="popChartType" role="menu" hidden></div>
  <div class="tv-pop wide" id="popIndicators" role="dialog" aria-label="Indicators" hidden></div>
  <div class="tv-pop" id="popReplay" role="dialog" aria-label="Replay" hidden>
    <h3>Replay</h3>
    <div class="frow"><label for="dayInput">Day</label><input class="field" type="date" id="dayInput"><span class="hidden-day" id="hiddenDay" hidden>Hidden day</span></div>
    <div class="frow"><label for="startSel">Start at</label>
      <select class="field" id="startSel">
        <option value="1080">18:00 Globex open</option><option value="180">03:00 London</option><option value="480">08:00</option>
        <option value="510">08:30 data</option><option value="540">09:00</option><option value="570">09:30 cash open</option>
        <option value="600">10:00</option><option value="720">12:00</option><option value="840">14:00</option><option value="930">15:30</option>
      </select></div>
    <label class="chk"><input type="checkbox" id="chkBlind"> Hide the date on random days</label>
    <div class="pop-actions"><button type="button" class="btn" id="btnRandom2">Random day</button><button type="button" class="btn primary" id="btnReload">Load</button></div>
    <p class="hint">Times are New York. Each day starts at the time you pick, with the earlier sessions already on the chart.</p>
  </div>
  <div class="tv-pop wide" id="popData" role="dialog" aria-label="Market data" hidden></div>
  <div class="tv-pop wide" id="popSettings" role="dialog" aria-label="Settings" hidden></div>
  <div class="tv-pop wide" id="popAccount" role="dialog" aria-label="Account" hidden></div>
  <div class="tv-pop menu-pop" id="popSpeed" role="menu" hidden></div>
  <div class="tv-pop menu-pop" id="popJump" role="menu" hidden></div>
  <div class="tv-pop wide" id="popHelp" role="dialog" aria-label="Keyboard shortcuts" hidden>
    <h3>Keyboard</h3>
    <div class="kbd-list">
      <kbd>Space</kbd><span>Play or pause</span>
      <kbd>→</kbd><span>Forward one bar</span>
      <kbd>B</kbd><span>Buy at the ask (market)</span>
      <kbd>S</kbd><span>Sell at the bid (market)</span>
      <kbd>F</kbd><span>Flatten the position</span>
      <kbd>Shift+T</kbd><span>Order panel</span>
      <kbd>Alt+T / J / H / V</kbd><span>Trend line, horizontal ray, horizontal line, vertical line</span>
      <kbd>Alt+F</kbd><span>Fib retracement</span>
      <kbd>Alt+Shift+R</kbd><span>Rectangle</span>
      <kbd>Alt+L / Alt+S</kbd><span>Long or short position planner</span>
      <kbd>Shift+drag</kbd><span>Measure a price range</span>
      <kbd>Alt+R</kbd><span>Reset the chart view</span>
      <kbd>Ctrl+Z</kbd><span>Undo a drawing change</span>
      <kbd>Del</kbd><span>Delete the selected drawing</span>
      <kbd>Shift+F</kbd><span>Fullscreen</span>
      <kbd>Esc</kbd><span>Cancel, deselect, close</span>
    </div>
    <p class="hint">Right-click the chart to place a limit or stop order at that price.</p>
  </div>
  <div class="tip" id="tip" role="tooltip" hidden></div>
  <div id="modalRoot"></div>
  <div class="toasts" id="toasts" aria-live="polite"></div>
</div>`;
