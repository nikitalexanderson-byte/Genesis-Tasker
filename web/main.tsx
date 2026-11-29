import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { GenesisCalendar } from "../app/GenesisCalendar";
import { browserLanguage, prepareLanguage } from "../app/i18n";
import { AppUrlCleaner } from "../app/AppUrlCleaner";
import { ButtonTooltips } from "../app/ButtonTooltips";
import { DialogDismissal } from "../app/DialogDismissal";
import { DialogHeaderActions } from "../app/DialogHeaderActions";
import { PrivateProductBoundary } from "../app/PrivateProductBoundary";
import { PrivateVaultGate } from "../app/PrivateVaultGate";
import { PrivateMigrationGate } from "../app/PrivateMigrationGate";
import { PrivateMembershipGate } from "../app/PrivateMembershipGate";
import { installWebBrandIcon } from "./web-brand-icon";
import "./visual-refinements.css";
import "../app/globals.css";
import "../app/dark-theme.css";
import "../app/tablet-layout.css";
import "../app/universal-ui.css";
import "../app/web-standart.css";
import "../app/experimental-theme.css";
import "../app/layout-refinements.css";
import "../app/popup-surfaces.css";
import "../app/dark-palettes.css";
import "../app/daylight-surfaces.css";
import "../app/green-classic-surfaces.css";
import "../app/lunar-hero-web.css";
import "./section-heading.css";
import "./habit-header.css";
import "./celestial-colors.css";
import "./header-brand.css";
import '../app/public-product.css';
import '../app/private-vault.css';

const APP_BASE = (process.env.NEXT_PUBLIC_GENESIS_BASE_PATH?.trim() || "").replace(/\/$/, "");
document.documentElement.dataset.genesisWeb = "true";
installWebBrandIcon(APP_BASE);

function prepareServiceWorkerRegistration() {
  const isLocalPreview = ["localhost", "127.0.0.1", "::1"].includes(window.location.hostname);
  if (process.env.NODE_ENV !== "production" || isLocalPreview || !("serviceWorker" in navigator)) return;

  let started = false;
  const register = () => {
    if (started) return;
    started = true;
    window.clearTimeout(fallback);
    void navigator.serviceWorker.register(`${APP_BASE}/sw.js`, {
      scope: `${APP_BASE || ""}/`,
      updateViaCache: "none",
    }).then(registration => registration.update()).catch(() => {
      // Offline support is optional for the current online page.
    });
  };
  // A locked or unavailable workspace still needs the worker for recovery flows.
  const fallback = window.setTimeout(register, 15_000);
  return () => { window.setTimeout(register, 700); };
}

const onStartupReady = prepareServiceWorkerRegistration();

const root = document.getElementById("root");

if (!root) {
  throw new Error("GENESIS root element is missing.");
}

void prepareLanguage(browserLanguage()).catch(() => undefined).then(() => {
  createRoot(root).render(
    <StrictMode>
      <AppUrlCleaner />
      <ButtonTooltips />
      <DialogDismissal />
      <DialogHeaderActions />
      <div id="genesis-app-content">
        <PrivateProductBoundary><GenesisCalendar onStartupReady={onStartupReady} /></PrivateProductBoundary>
      </div>
      <PrivateVaultGate />
      <PrivateMigrationGate />
      <PrivateMembershipGate />
    </StrictMode>,
  );
});

import './project-calendar-contrast.css';
