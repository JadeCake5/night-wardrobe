import * as React from "react";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { SidecarStatus } from "../../electron/types";
import { Spinner, ToastProvider, TooltipProvider } from "./design-system";
import { ComfyDeployPage } from "./features/comfy-deploy/ComfyDeployPage";
import { DashboardPage } from "./features/dashboard/DashboardPage";
import { LorasPage } from "./features/loras/LorasPage";
import { TagsPage } from "./features/tags/TagsPage";
import type { PlatformBridge } from "./platform/bridge";
import { AppShell } from "./shell/AppShell";
import { ShellProvider } from "./shell/ShellContext";

// M2 创作主链路五页与 M3 收官五页均按需分包懒加载，控制主包体积
const WorkshopPage = React.lazy(() =>
  import("./features/workshop/WorkshopPage").then((m) => ({
    default: m.WorkshopPage,
  })),
);
const CharactersPage = React.lazy(() =>
  import("./features/characters/CharactersPage").then((m) => ({
    default: m.CharactersPage,
  })),
);
const RecipesPage = React.lazy(() =>
  import("./features/recipes/RecipesPage").then((m) => ({
    default: m.RecipesPage,
  })),
);
const GalleryPage = React.lazy(() =>
  import("./features/gallery/GalleryPage").then((m) => ({
    default: m.GalleryPage,
  })),
);
const WorkflowsPage = React.lazy(() =>
  import("./features/workflows/WorkflowsPage").then((m) => ({
    default: m.WorkflowsPage,
  })),
);
const VideoDecryptPage = React.lazy(() =>
  import("./features/video-decrypt/VideoDecryptPage").then((m) => ({
    default: m.VideoDecryptPage,
  })),
);
const MangaPage = React.lazy(() =>
  import("./features/manga/MangaPage").then((m) => ({
    default: m.MangaPage,
  })),
);
const UpdatePage = React.lazy(() =>
  import("./features/system/UpdatePage").then((m) => ({
    default: m.UpdatePage,
  })),
);
const SettingsPage = React.lazy(() =>
  import("./features/system/SettingsPage").then((m) => ({
    default: m.SettingsPage,
  })),
);
const GachaPage = React.lazy(() =>
  import("./features/gacha/GachaPage").then((m) => ({
    default: m.GachaPage,
  })),
);

function RouteLoadingFallback() {
  return (
    <div
      data-testid="route-lazy-fallback"
      className="flex-1 min-h-0 flex items-center justify-center bg-[var(--bg-l0)]"
    >
      <Spinner label="正在加载页面模块..." />
    </div>
  );
}

export interface AppContentProps {
  bridge?: PlatformBridge;
  initialSidecarStatus?: SidecarStatus;
  initialApiBaseUrl?: string;
}

export function AppRoutes() {
  return (
    <React.Suspense fallback={<RouteLoadingFallback />}>
      <Routes>
        <Route path="/" element={<DashboardPage />} />
        <Route path="/workshop" element={<WorkshopPage />} />
        <Route path="/gacha" element={<GachaPage />} />
        <Route path="/comfy-deploy" element={<ComfyDeployPage />} />
        <Route path="/tags" element={<TagsPage />} />
        <Route path="/characters" element={<CharactersPage />} />
        <Route path="/recipes" element={<RecipesPage />} />
        <Route path="/gallery" element={<GalleryPage />} />
        <Route path="/loras" element={<LorasPage />} />
        <Route path="/workflows" element={<WorkflowsPage />} />
        <Route path="/video-decrypt" element={<VideoDecryptPage />} />
        <Route path="/manga" element={<MangaPage />} />
        <Route path="/update" element={<UpdatePage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </React.Suspense>
  );
}

export function AppContent({
  bridge,
  initialSidecarStatus,
  initialApiBaseUrl,
}: AppContentProps) {
  return (
    <TooltipProvider>
      <ToastProvider>
        <ShellProvider
          bridge={bridge}
          initialSidecarStatus={initialSidecarStatus}
          initialApiBaseUrl={initialApiBaseUrl}
        >
          <AppShell>
            <AppRoutes />
          </AppShell>
        </ShellProvider>
      </ToastProvider>
    </TooltipProvider>
  );
}

export function App() {
  const [queryClient] = React.useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            refetchOnWindowFocus: false,
            retry: 0,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <HashRouter>
        <AppContent />
      </HashRouter>
    </QueryClientProvider>
  );
}

export default App;
