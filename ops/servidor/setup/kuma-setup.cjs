// One-shot: create admin (from stdin KEY=VALUE) and HTTP monitors.
// Never prints passwords or tokens.
const { io } = require("socket.io-client");
const fs = require("fs");

function loadCreds() {
  const raw = fs.readFileSync(0, "utf8");
  const creds = {};
  for (const line of raw.split("\n")) {
    if (!line || line.startsWith("#") || !line.includes("=")) continue;
    const i = line.indexOf("=");
    creds[line.slice(0, i)] = line.slice(i + 1);
  }
  if (!creds.USERNAME || !creds.PASSWORD) {
    throw new Error("missing USERNAME or PASSWORD");
  }
  return creds;
}

function emit(socket, event, ...args) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout on ${event}`)), 20000);
    socket.emit(event, ...args, (res) => {
      clearTimeout(t);
      resolve(res);
    });
  });
}

async function main() {
  const creds = loadCreds();
  const socket = io("http://127.0.0.1:3001", {
    transports: ["websocket"],
    reconnection: false,
  });

  await new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("connect timeout")), 15000);
    socket.once("connect", () => {
      clearTimeout(t);
      resolve();
    });
    socket.once("connect_error", (err) => {
      clearTimeout(t);
      reject(err);
    });
  });

  // Server emits "setup" when no user exists; wait briefly but don't hang if already past it
  await new Promise((resolve) => {
    const t = setTimeout(resolve, 1500);
    socket.once("setup", () => {
      clearTimeout(t);
      resolve();
    });
    socket.once("info", () => {
      clearTimeout(t);
      resolve();
    });
  });

  const need = await emit(socket, "needSetup");
  if (need === true) {
    const setupRes = await emit(socket, "setup", creds.USERNAME, creds.PASSWORD);
    if (!setupRes || setupRes.ok !== true) {
      throw new Error("setup failed: " + (setupRes && setupRes.msg ? setupRes.msg : "unknown"));
    }
    console.log("setup_ok");
  } else {
    console.log("setup_already_done");
  }

  const loginRes = await emit(socket, "login", {
    username: creds.USERNAME,
    password: creds.PASSWORD,
    token: "",
  });
  if (!loginRes || loginRes.ok !== true) {
    throw new Error("login failed: " + (loginRes && loginRes.msg ? loginRes.msg : "unknown"));
  }
  console.log("login_ok");

  const existing = [];
  await new Promise((resolve) => {
    const t = setTimeout(resolve, 2500);
    socket.once("monitorList", (list) => {
      clearTimeout(t);
      if (list && typeof list === "object") {
        for (const id of Object.keys(list)) {
          const m = list[id];
          if (m && m.name) existing.push(m.name);
        }
      }
      resolve();
    });
  });

  const wanted = [
    {
      type: "http",
      name: "Fanlink web",
      url: "https://app.fanlinkcrm.com",
      method: "GET",
      interval: 60,
      retryInterval: 60,
      resendInterval: 0,
      maxretries: 2,
      timeout: 30,
      active: 1,
      accepted_statuscodes: ["200-299"],
      notificationIDList: {},
    },
    {
      type: "http",
      name: "Fanlink health",
      url: "https://app.fanlinkcrm.com/api/health",
      method: "GET",
      interval: 60,
      retryInterval: 60,
      resendInterval: 0,
      maxretries: 2,
      timeout: 15,
      active: 1,
      accepted_statuscodes: ["200-299"],
      notificationIDList: {},
    },
  ];

  for (const mon of wanted) {
    if (existing.includes(mon.name)) {
      console.log("monitor_exists " + mon.name);
      continue;
    }
    const res = await emit(socket, "add", mon);
    if (!res || res.ok !== true) {
      throw new Error("add " + mon.name + " failed: " + (res && res.msg ? res.msg : "unknown"));
    }
    console.log("monitor_added " + mon.name + " id=" + (res.monitorID || "?"));
  }

  socket.close();
}

main().catch((err) => {
  console.error("FAILED " + err.message);
  process.exit(1);
});
