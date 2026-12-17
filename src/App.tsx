import type { ReactNode } from "react";
import { Layout } from "./components/Layout";
import { useNetwork } from "./lib/network";
import { segments, usePath } from "./lib/router";
import { Address } from "./pages/Address";
import { Alerts } from "./pages/Alerts";
import { ApiDocs } from "./pages/ApiDocs";
import { BlockDetail } from "./pages/BlockDetail";
import { Blocks } from "./pages/Blocks";
import { Broadcast } from "./pages/Broadcast";
import { Explainer } from "./pages/Explainer";
import { Home } from "./pages/Home";
import { Lightning, LightningNode } from "./pages/Lightning";
import { Mempool } from "./pages/Mempool";
import { Mining } from "./pages/Mining";
import { NotFound } from "./pages/NotFound";
import { Pqsb } from "./pages/Pqsb";
import { PqsbReview } from "./pages/PqsbReview";
import { PqsbScanner } from "./pages/PqsbScanner";
import { Psbt } from "./pages/Psbt";
import { Boost, FeeCalculator, ToolsIndex, VerifyMessage } from "./pages/Tools";
import { TxDetail } from "./pages/TxDetail";
import { Txs } from "./pages/Txs";
import { Watchlist } from "./pages/Watchlist";
import { WatchWallet } from "./pages/WatchWallet";

export function App() {
  const path = usePath();
  const network = useNetwork();
  const segs = segments(path);
  const root = segs[0] ?? "";

  let page: ReactNode;
  switch (root) {
    case "":
      page = <Home />;
      break;
    case "blocks":
      page = <Blocks />;
      break;
    case "block":
      page = segs[1] ? <BlockDetail key={segs[1]} id={segs[1]} /> : <NotFound path={path} />;
      break;
    case "txs":
      page = <Txs />;
      break;
    case "tx":
      page = segs[1] ? <TxDetail key={segs[1]} txid={segs[1]} /> : <NotFound path={path} />;
      break;
    case "address":
      page = segs[1] ? <Address key={segs[1]} addr={segs[1]} /> : <NotFound path={path} />;
      break;
    case "mempool":
      page = <Mempool />;
      break;
    case "mining":
      page = <Mining />;
      break;
    case "lightning":
      page = segs[1] === "node" && segs[2] ? <LightningNode key={segs[2]} pubkey={segs[2]} /> : <Lightning />;
      break;
    case "tools":
      page =
        segs[1] === "broadcast" ? (
          <Broadcast />
        ) : segs[1] === "psbt" ? (
          <Psbt />
        ) : segs[1] === "fee" ? (
          <FeeCalculator />
        ) : segs[1] === "verify" ? (
          <VerifyMessage />
        ) : segs[1] === "boost" ? (
          <Boost />
        ) : (
          <ToolsIndex />
        );
      break;
    case "watchlist":
      page = <Watchlist />;
      break;
    case "watch-wallet":
      page = <WatchWallet />;
      break;
    case "alerts":
      page = <Alerts />;
      break;
    case "pqsb":
      page =
        segs[1] === "explainer" ? (
          <Explainer />
        ) : segs[1] === "review" ? (
          <PqsbReview />
        ) : segs[1] === "scanner" ? (
          <PqsbScanner />
        ) : (
          <Pqsb />
        );
      break;
    case "api-docs":
      page = <ApiDocs />;
      break;
    default:
      page = <NotFound path={path} />;
  }

  // Remount the page on a network switch so no page keeps state from another chain.
  return (
    <Layout>
      <div key={network} style={{ display: "contents" }}>
        {page}
      </div>
    </Layout>
  );
}
