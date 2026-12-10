#!/bin/bash
# ═══════════════════════════════════════════════════════════════
#  mqvi — LiveKit Auto-Setup Script (Linux)
#
#  Sets up a LiveKit voice server with a single command:
#    1. Download LiveKit binary (official install script)
#    2. Open firewall ports (UFW / firewalld)
#    3. Generate API Key + Secret
#    4. Create livekit.yaml config
#    5. Start LiveKit as a systemd service
#
#  Usage:
#    curl -fsSL https://raw.githubusercontent.com/akinalpfdn/Mqvi/main/deploy/livekit-setup.sh | sudo bash
#
# ═══════════════════════════════════════════════════════════════

set -e

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color

INSTALL_DIR="/opt/livekit"

echo ""
echo -e "${CYAN}═══════════════════════════════════════${NC}"
echo -e "${CYAN}  mqvi LiveKit Setup Script (Linux)${NC}"
echo -e "${CYAN}═══════════════════════════════════════${NC}"
echo ""

# ─── Root check ───
if [ "$EUID" -ne 0 ]; then
    echo -e "${RED}Error: This script must be run as root.${NC}"
    echo "Usage: sudo bash livekit-setup.sh"
    echo "  or:  curl -fsSL <url> | sudo bash"
    exit 1
fi

# ─── 1/5: Download LiveKit Binary ───
echo -e "${YELLOW}[1/5] Installing LiveKit...${NC}"
if command -v livekit-server &> /dev/null; then
    LK_VERSION=$(livekit-server --version 2>/dev/null || echo "installed")
    echo -e "${GREEN}  LiveKit already installed: ${LK_VERSION}${NC}"
else
    # Pinned rather than get.livekit.io's newest: a release we have not tested never reaches a
    # self-hoster. Every pin is listed in deploy/livekit-upgrade.md and moves together.
    LK_VERSION="v1.14.0"
    case "$(uname -m)" in
        x86_64|amd64)  LK_ARCH="amd64" ;;
        aarch64|arm64) LK_ARCH="arm64" ;;
        *) echo -e "${RED}  Unsupported architecture: $(uname -m)${NC}"; exit 1 ;;
    esac
    echo "  Downloading LiveKit ${LK_VERSION}..."
    curl -fsSL "https://github.com/livekit/livekit/releases/download/${LK_VERSION}/livekit_${LK_VERSION#v}_linux_${LK_ARCH}.tar.gz" \
        | tar xz -C /usr/local/bin livekit-server
    chmod +x /usr/local/bin/livekit-server
    echo -e "${GREEN}  LiveKit ${LK_VERSION} installed.${NC}"
fi

# ─── 2/5: Open Firewall Ports ───
echo -e "${YELLOW}[2/5] Opening firewall ports...${NC}"
if command -v ufw &> /dev/null; then
    ufw allow 7880/tcp   >/dev/null 2>&1
    ufw allow 7881/tcp   >/dev/null 2>&1
    ufw allow 7882/udp   >/dev/null 2>&1
    ufw allow 50000:60000/udp >/dev/null 2>&1
    ufw --force enable    >/dev/null 2>&1
    echo -e "${GREEN}  Ports opened: 7880/tcp, 7881/tcp, 7882/udp, 50000-60000/udp${NC}"
elif command -v firewall-cmd &> /dev/null; then
    firewall-cmd --permanent --add-port=7880/tcp  >/dev/null 2>&1
    firewall-cmd --permanent --add-port=7881/tcp  >/dev/null 2>&1
    firewall-cmd --permanent --add-port=7882/udp  >/dev/null 2>&1
    firewall-cmd --permanent --add-port=50000-60000/udp >/dev/null 2>&1
    firewall-cmd --reload >/dev/null 2>&1
    echo -e "${GREEN}  Ports opened (firewalld): 7880/tcp, 7881/tcp, 7882/udp, 50000-60000/udp${NC}"
else
    echo -e "${YELLOW}  No firewall manager found (ufw/firewalld). Make sure ports 7880, 7881, 7882, 50000-60000 are open.${NC}"
fi

# ─── 3/5: Generate Credentials ───
echo -e "${YELLOW}[3/5] Generating credentials...${NC}"
API_KEY="LiveKitKey$(openssl rand -hex 4)"
API_SECRET=$(openssl rand -base64 32 | tr -d '/+=' | head -c 32)
echo -e "${GREEN}  API Key:    ${API_KEY}${NC}"
echo -e "${GREEN}  API Secret: ${API_SECRET}${NC}"

# ─── 4/5: Create livekit.yaml ───
echo -e "${YELLOW}[4/5] Creating config...${NC}"
mkdir -p "$INSTALL_DIR"

cat > "${INSTALL_DIR}/livekit.yaml" << EOF
port: 7880
rtc:
  tcp_port: 7881
  port_range_start: 50000
  port_range_end: 60000
  use_external_ip: true
keys:
  ${API_KEY}: ${API_SECRET}
EOF

echo -e "${GREEN}  Config saved to ${INSTALL_DIR}/livekit.yaml${NC}"

# ─── 5/5: Create and Start Systemd Service ───
echo -e "${YELLOW}[5/5] Setting up LiveKit service...${NC}"

# Locate livekit-server binary
LK_BIN=$(command -v livekit-server 2>/dev/null || echo "/usr/local/bin/livekit-server")

cat > /etc/systemd/system/livekit.service << EOF
[Unit]
Description=LiveKit SFU Server
After=network.target

[Service]
Type=simple
ExecStart=${LK_BIN} --config ${INSTALL_DIR}/livekit.yaml
Restart=always
RestartSec=5
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable livekit  >/dev/null 2>&1
systemctl restart livekit

# Verify it started
sleep 2
if systemctl is-active --quiet livekit; then
    echo -e "${GREEN}  LiveKit service is running on port 7880.${NC}"
else
    echo -e "${RED}  LiveKit failed to start. Run 'journalctl -u livekit -n 20' to see what went wrong.${NC}"
    exit 1
fi

# ─── Result ───
PUBLIC_IP=$(curl -s --max-time 5 https://api.ipify.org 2>/dev/null || curl -s --max-time 5 https://ifconfig.me 2>/dev/null || echo "YOUR_SERVER_IP")

# ─── Verify external port accessibility ───
# LiveKit is running on port 7880. Try to reach it from the public IP
# to confirm that firewall rules are working correctly.
# On a VPS the public IP is usually the server's own IP, so this works reliably.
echo ""
echo -e "${YELLOW}Verifying external port accessibility...${NC}"

PORTS_VERIFIED=false
if [ "$PUBLIC_IP" != "YOUR_SERVER_IP" ]; then
    HTTP_CODE=$(curl -s -o /dev/null -w '%{http_code}' --connect-timeout 5 "http://${PUBLIC_IP}:7880" 2>/dev/null)
    if [ "$HTTP_CODE" = "200" ]; then
        PORTS_VERIFIED=true
    fi
fi

if [ "$PORTS_VERIFIED" = true ]; then
    echo -e "${GREEN}  Port 7880 is externally accessible!${NC}"
else
    echo -e "${YELLOW}  Could not verify external access from this machine.${NC}"
fi

echo ""
echo -e "${CYAN}═══════════════════════════════════════${NC}"
echo -e "${GREEN}  LiveKit is running!${NC}"
echo -e "${CYAN}═══════════════════════════════════════${NC}"
echo ""
echo -e "  Use these values in mqvi when creating a self-hosted server:"
echo ""
echo -e "  ${CYAN}URL:        ${NC}ws://${PUBLIC_IP}:7880"
echo -e "  ${CYAN}API Key:    ${NC}${API_KEY}"
echo -e "  ${CYAN}API Secret: ${NC}${API_SECRET}"

# Show cloud firewall warning only if ports could not be verified
if [ "$PORTS_VERIFIED" = true ]; then
    echo ""
    echo -e "  ${GREEN}Ports are externally accessible. You're all set!${NC}"
else
    echo ""
    echo -e "  ${YELLOW}╔══════════════════════════════════════════════════════════╗${NC}"
    echo -e "  ${YELLOW}║  IMPORTANT: CLOUD FIREWALL                             ║${NC}"
    echo -e "  ${YELLOW}║                                                        ║${NC}"
    echo -e "  ${YELLOW}║  Could not verify external port access.                ║${NC}"
    echo -e "  ${YELLOW}║  If your VPS provider has a web-based firewall         ║${NC}"
    echo -e "  ${YELLOW}║  (Hetzner, DigitalOcean, AWS Security Groups, etc.),   ║${NC}"
    echo -e "  ${YELLOW}║  make sure these ports are open:                       ║${NC}"
    echo -e "  ${YELLOW}║                                                        ║${NC}"
    echo -e "  ${YELLOW}║    7880  TCP   (signaling)                             ║${NC}"
    echo -e "  ${YELLOW}║    7881  TCP   (TURN relay)                            ║${NC}"
    echo -e "  ${YELLOW}║    7882  UDP   (media)                                 ║${NC}"
    echo -e "  ${YELLOW}║    50000-60000 UDP (ICE candidates)                    ║${NC}"
    echo -e "  ${YELLOW}╚══════════════════════════════════════════════════════════╝${NC}"
fi

echo ""
echo -e "  Manage: systemctl {start|stop|restart|status} livekit"
echo -e "  Logs:   journalctl -u livekit -f"
echo -e "  Config: ${INSTALL_DIR}/livekit.yaml"
echo ""
echo -e "${CYAN}═══════════════════════════════════════${NC}"
