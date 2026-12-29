# GyroidVault

[![Version](https://img.shields.io/github/v/release/TeeCodeDev/GyroidVault?label=version&color=blue)](https://github.com/TeeCodeDev/GyroidVault/releases)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-purple.svg)](LICENSE)
[![Docker](https://img.shields.io/badge/docker-ghcr.io-cyan.svg)](https://github.com/TeeCodeDev/GyroidVault/pkgs/container/gyroidvault)
[![Website](https://img.shields.io/badge/website-gyroidvault.com-emerald.svg)](https://gyroidvault.com)

**GyroidVault** is a fast, self-hosted 3D model vault and slicing workspace built for 3D printing enthusiasts, makers, and print farm owners. Organize your STL, 3MF, STEP, G-Code, and media files on your own hardware, inspect multi-part assemblies in a 3D studio, track multi-part print progress, and send slices directly to your printers.

🌐 **Official Website:** [gyroidvault.com](https://gyroidvault.com)  
📖 **Documentation & Wiki:** [GitHub Wiki](https://github.com/TeeCodeDev/GyroidVault/wiki)  
📦 **Releases & Changelogs:** [GitHub Releases](https://github.com/TeeCodeDev/GyroidVault/releases)

---

## Screenshots

<table style="border: none; border-collapse: collapse; width: 100%;">
  <tr>
    <td style="padding: 6px; border: none; width: 50%;">
      <img src="screenshots/library-grid.png" alt="Library Grid View & Collages" style="border-radius: 8px; width: 100%;">
      <p align="center"><em>Library Grid with Dynamic 2x2 Collages & Quick Tags</em></p>
    </td>
    <td style="padding: 6px; border: none; width: 50%;">
      <img src="screenshots/studio-model-detail.png" alt="Studio 2.0 Model Detail Workspace" style="border-radius: 8px; width: 100%;">
      <p align="center"><em>Model Detail Workspace with Millimeter Dimensions</em></p>
    </td>
  </tr>
  <tr>
    <td style="padding: 6px; border: none; width: 50%;">
      <img src="screenshots/studio-pawn.png" alt="Interactive 3D Studio & Filament Swatches" style="border-radius: 8px; width: 100%;">
      <p align="center"><em>Interactive 3D Studio with Real-Time Filament Swatches</em></p>
    </td>
    <td style="padding: 6px; border: none; width: 50%;">
      <img src="screenshots/GyroidVault-Dashboard_page.png" alt="Dashboard Statistics" style="border-radius: 8px; width: 100%;">
      <p align="center"><em>Dashboard Statistics & Material Usage Tracking</em></p>
    </td>
  </tr>
</table>

---

## Core Features

### 3D Studio, Media & Previewing
- **Interactive 3D Studio:** Smooth WebGL rendering for STL, 3MF (including Z-up orientation & multi-color filament/vertex paints), and STEP files with isometric presets, wireframe, X-ray inspection, an interactive Parts Drawer, and automatic or 1-click 3D thumbnail snapshots.
- **Filament & Line-Type G-Code Previewer:** Server-side worker caching turns `.gcode` plates into compact toolpaths colored by filament or line type (walls, infill, supports, prime tower) with an interactive legend, layer slider, Z-heights, and nozzle/bed temperature readouts.
- **Photo Gallery Lightbox & Video Playback:** Browse uploaded project photos in a full-screen lightbox (`ArrowLeft` / `ArrowRight` / `Escape`) and play `.mp4` / `.webm` print videos directly from the model detail page.

### Library Organization & Print Workflow
- **Flexible Scanning (Folder Mode vs. File Mode):** Point GyroidVault to existing NAS/Unraid folders. Group subfolders into multi-part assemblies or index standalone files with automatic companion image/G-code pairing and deep ZIP archive inspection.
- **Unmounted Storage Protection:** Refuses to purge database entries if an external NFS/SMB share or storage array is unmounted or empty during disk sync, with configurable spin-down-friendly intervals.
- **Typed Search, Smart Collections & Maintenance Filters:** Filter with operators (`tag:`, `-tag:`, `cat:`, `format:`, `user:`), find *Uncategorized* or *Untagged* models, or save dynamic **Smart Collections** that update automatically.
- **Kit Checklist & Model Versions:** Track per-part print status (`pending`, `printed`, `failed`) with progress badges on cards, link model iterations with `LATEST`/`NEWER`/`OLDER` badges, and log print history per material.
- **Power Batch Editing & Duplicate Finder:** `Ctrl+Click` or `Shift+Click` for bulk tagging, category assignment, collection management, and SHA-256 duplicate file scanning.
- **URL Import:** Import public model metadata or direct `.stl` / `.3mf` / `.zip` links via `POST /api/models/import`.

### Integrations, Automation & Customization
- **Native MCP Server (Model Context Protocol):** Built-in JSON-RPC 2.0 server over authenticated SSE (`/api/mcp/sse`) and stdio (`npm run mcp`) for Claude Desktop, Cursor, and local AI agents.
- **Moonraker & Klipper Integration:** Send sliced G-Code files directly to your connected printers with a single click.
- **1-Click Backup & Restore:** Export and restore your SQLite database and thumbnails as a `.zip` archive from Settings.
- **Customizable Themes & Module Toggles:** 6 themes, 6 accent colors, grid density options (*Compact*, *Comfortable*, *Large*), configurable landing page, and toggles to hide unused modules.

---

## Quick Start (Docker Compose)

The recommended installation method is using Docker Compose:

```yaml
services:
  gyroidvault:
    image: ghcr.io/teecodedev/gyroidvault:latest
    container_name: gyroidvault
    ports:
      - "3457:3000"
    volumes:
      - ./data:/app/data
      - /path/to/your/3dprints:/library
    environment:
      - NODE_ENV=production
      - PORT=3000
      - LIBRARY_PATH=/library
    restart: unless-stopped
```

1. Replace `/path/to/your/3dprints` with the directory path where your 3D files live.
2. Start the service:
   ```bash
   docker compose up -d
   ```
3. Open your browser and go to `http://localhost:3457` (or your server IP).

> 💡 **Unraid Users:** GyroidVault is available directly in the Unraid Community Applications store. Search for `GyroidVault` to install with pre-configured templates!

---

## Initial Setup

### 1. Register the Administrator
The first user account created on a fresh GyroidVault installation is automatically promoted to **Administrator**. No invite code is required for the initial setup.

### 2. Optional: Configure OIDC / SSO or SMTP Mail
- **OIDC / SSO:** Configure Authentik, Keycloak, Authelia, or Okta under **Settings → Security** with `.well-known/openid-configuration` discovery, PKCE + JWKS verification, JIT provisioning, and group-to-role mapping.
- **SMTP & Mail:** Enable password recovery and user invites under **Settings → SMTP & Mail** and verify with **Send Test Email**.

### 3. Connect Moonraker / Klipper Printers
1. Go to **Settings → Printers**.
2. Add your printer name, Moonraker HTTP URL (e.g., `http://192.168.1.50:7125`), and optional API key.
3. You can now send G-Code files straight to your printer from any model detail page!

---

## Manual Installation (Without Docker)

For running directly on bare metal or custom homelab environments:

```bash
# 1. Clone the repository
git clone https://github.com/TeeCodeDev/GyroidVault.git
cd GyroidVault

# 2. Install dependencies (Node.js 20+ required)
npm ci

# 3. Setup configuration
cp .env.example .env

# 4. Start the server
npm start
```

---

## Security & Privacy

- **100% Local & Self-Hosted:** Everything lives on your own storage in an atomic-persisted SQLite database. No mandatory cloud accounts, no third-party trackers, no telemetry.
- **Role-Based Access Control (RBAC) & Private Collections:** Admin, Uploader, and Viewer roles, private collections, and expiring public share links.
- **Authentication & API Keys:** OIDC with JWKS + PKCE + nonce validation, CSRF protection, revocable expiring API keys, and IP auto-blocking on repeated failed logins.
- **Strict Path Confinement & SSRF Guards:** File reads, uploads, and folder actions stay strictly inside `LIBRARY_PATH` and `UPLOADS_DIR`, with URL validation on outbound requests.

---

## Slicer URL Handlers

GyroidVault supports direct 1-click file launching into major slicers via desktop URI protocols using URL-safe model filenames:
- **OrcaSlicer:** `orcaslicer://`
- **Bambu Studio:** `bambustudio://` (automatic on-the-fly `.3mf` packaging for raw STL files)
- **Creality Print:** `crealityprintlink://`
- **Elegoo Slicer:** `elegooslicer://`
- **Ultimaker Cura:** `cura://`

---

## Community & Support

- **Bug Reports & Feature Requests:** [GitHub Issues](https://github.com/TeeCodeDev/GyroidVault/issues)
- **Official Documentation:** [GyroidVault Wiki](https://github.com/TeeCodeDev/GyroidVault/wiki)
- **Website:** [gyroidvault.com](https://gyroidvault.com)
- **Support the Project:** If you enjoy using GyroidVault, you can support ongoing maintenance via [Ko-fi](https://ko-fi.com/D1D51ZGUNL).

---

## License

GyroidVault is open-source software licensed under the **GNU Affero General Public License v3.0 (AGPL-3.0)**. See the [LICENSE](LICENSE) file for complete details.
