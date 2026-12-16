import type { ReactNode } from "react";
import { Layout } from "./components/Layout";
import { segments, usePath } from "./lib/router";
import { Address } from "./pages/Address";
import { ApiDocs } from "./pages/ApiDocs";
import { BlockDetail } from "./pages/BlockDetail";
import { Blocks } from "./pages/Blocks";
import { Home } from "./pages/Home";
import { Mempool } from "./pages/Mempool";
import { Mining } from "./pages/Mining";
import { NotFound } from "./pages/NotFound";
import { Pqsb } from "./pages/Pqsb";
import { TxDetail } from "./pages/TxDetail";
import { Txs } from "./pages/Txs";

export function App() {
  const path = usePath();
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
    case "pqsb":
      page = <Pqsb />;
      break;
    case "api-docs":
      page = <ApiDocs />;
      break;
    default:
      page = <NotFound path={path} />;
  }

  return <Layout>{page}</Layout>;
}
