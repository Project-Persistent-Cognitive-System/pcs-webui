import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import App from "./app";
import { RouterProvider } from "react-aria-components";
import { migrateBookmark, navigate } from "./routing";
import "./index.css";

const client = new QueryClient({ defaultOptions: { queries: { retry: 1, staleTime: 1500 } } });
const root = document.getElementById("root");
if (!root) throw new Error("PCS WebUI root is missing");
migrateBookmark();
createRoot(root).render(
  <StrictMode>
    <RouterProvider navigate={navigate}><QueryClientProvider client={client}><App /></QueryClientProvider></RouterProvider>
  </StrictMode>,
);
