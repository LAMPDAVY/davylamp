// The site's wallet connection, shared by every page: Reown AppKit on Sepolia, loaded only when a visitor
// asks to connect (the bundle is about 4 MB) or already connected on an earlier visit. A wallet connected on
// one page is connected on the others, because AppKit keeps its session in localStorage.
//
//   import { wallet, loadKit, onChange, mountNavButton } from "/wallet.js";

const PROJECT_ID = "28bbe6b3b069cd1dad1b368a876706ce"; // Reown project id; public by design
const APPKIT = "https://cdn.jsdelivr.net/npm/@reown/appkit-cdn@2.0.0/dist/appkit.js";

/** Live state; `kit`, `core` (wagmi core actions) and `config` exist once AppKit has loaded. */
export const wallet = { kit: null, core: null, config: null, sepolia: null, address: null, chainId: null, loading: false };

const listeners = new Set();
const emit = () => { for (const f of listeners) f(wallet); };

/** Calls `f` now and on every change of account, network or loading state. */
export function onChange(f) {
  listeners.add(f);
  f(wallet);
  return () => listeners.delete(f);
}

let pending = null;
export function loadKit() {
  if (pending) return pending;
  wallet.loading = true;
  emit();
  pending = import(APPKIT).then(({ createAppKit, WagmiAdapter, WagmiCore, networks }) => {
    const nets = [networks.sepolia];
    const adapter = new WagmiAdapter({ projectId: PROJECT_ID, networks: nets });
    const kit = createAppKit({
      adapters: [adapter],
      networks: nets,
      defaultNetwork: networks.sepolia,
      projectId: PROJECT_ID,
      metadata: { name: "Davy testnet", description: "Training rungs and the lamp relay on Sepolia", url: location.origin, icons: [] },
      features: { analytics: false, email: false, socials: false, swaps: false, onramp: false, history: false, send: false },
      themeMode: "light",
      themeVariables: { "--w3m-accent": "#2B54C9", "--w3m-border-radius-master": "1px", "--w3m-font-family": "Archivo, system-ui, sans-serif" },
    });
    Object.assign(wallet, { kit, core: WagmiCore, config: adapter.wagmiConfig, sepolia: networks.sepolia, loading: false });
    kit.subscribeAccount((a) => { wallet.address = a?.isConnected ? a.address : null; emit(); });
    kit.subscribeNetwork((n) => { wallet.chainId = n?.chainId ? Number(n.chainId) : null; emit(); });
    emit();
    return kit;
  });
  pending.catch(() => {
    pending = null;
    wallet.loading = false;
    emit();
  });
  return pending;
}

/** Opens the wallet window: the connect view, or the account view once connected. */
export async function openWallet() {
  (await loadKit()).open();
}

const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;

/** Turns a button into the site's wallet button: "Connect wallet", then the short address. */
export function mountNavButton(button) {
  button.addEventListener("click", () => {
    openWallet().catch(() => {
      button.textContent = "Wallet unavailable";
      setTimeout(() => label(wallet), 2500);
    });
  });
  const narrow = matchMedia("(max-width: 600px)");
  const label = (w) => {
    const connect = narrow.matches ? "Connect" : "Connect wallet";
    button.textContent = w.loading ? "Loading" : w.address ? short(w.address) : connect;
    button.title = w.address ? `Connected: ${w.address}` : "";
    button.dataset.connected = w.address ? "true" : "false";
    button.disabled = w.loading;
  };
  onChange(label);
  narrow.addEventListener("change", () => label(wallet));
}

// Restore a wallet connected on an earlier visit without waiting for a click.
if (Object.keys(localStorage).some((k) => k.startsWith("wagmi.") || k.startsWith("@appkit/"))) loadKit().catch(() => {});
