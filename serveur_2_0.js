/**
 * server.js
 * - Express HTTP server for serving saved images and simple REST
 * - WebSocket server (ws) on same HTTP server
 * - Protocol:
 *    * Clients send JSON text messages
 *    * Register: { type: "register", device: "esp32cam"|"esp32std"|"android" }
 *    * binary_start: { type: "binary_start", filename: "photo_xxx.jpg" } -> server expects next binary frame to be image bytes and saves file
 *    * Alerts: { type: "alert", ... } -> server broadcasts to android clients
 *    * Commands from android: { type: "command", target: "esp32cam", command: "take_photo" }
 */

const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const WebSocket = require('ws');
const cors = require('cors');

const app = express();
app.use(cors());
app.use(express.json());

const UPLOAD_DIR = path.join(__dirname, 'uploads');
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR);

app.use('/images', express.static(UPLOAD_DIR));

const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

let androidClients = new Set();
let espClients = new Set();
// map to hold pending binary filenames for ws clients (ws => filename)
const pendingBinary = new Map();

function broadcastToAndroid(obj){
  const txt = JSON.stringify(obj);
  androidClients.forEach(ws=>{
    if(ws.readyState === WebSocket.OPEN) ws.send(txt);
  });
}

// helper to find esp by device name (registered ws have ws.device)
function findEspByDevice(device){
  for(const ws of espClients){
    if(ws.device === device && ws.readyState === WebSocket.OPEN) return ws;
  }
  return null;
}

wss.on('connection', (ws, req) => {
  console.log('WS connected from', req.socket.remoteAddress);
  ws.on('message', (message, isBinary) => {
    try{
      if(isBinary){
        // expect pending filename for this ws
        if(pendingBinary.has(ws)){
          const filename = pendingBinary.get(ws);
          const filePath = path.join(UPLOAD_DIR, filename);
          fs.writeFileSync(filePath, message);
          console.log("Saved image:", filename);
          // broadcast to android clients info about new photo
          broadcastToAndroid({ type: "photo", filename: filename, url: "/images/" + filename });
          pendingBinary.delete(ws);
        } else {
          console.log("Received binary but no pending filename. Ignored.");
        }
        return;
      }

      // not binary => text JSON
      const txt = message.toString();
      let obj = {};
      try { obj = JSON.parse(txt); } catch(e){ console.log("Invalid JSON:", txt); return; }

      if(obj.type === "register"){
        ws.device = obj.device || "unknown";
        if(ws.device === "android"){
          androidClients.add(ws);
          console.log("Android registered");
        } else {
          espClients.add(ws);
          console.log("ESP registered:", ws.device);
        }
        return;
      }

      if(obj.type === "binary_start"){
        // store filename, next binary frame will be image
        if(!obj.filename) {
          console.log("binary_start without filename");
          return;
        }
        pendingBinary.set(ws, obj.filename);
        console.log("Binary start for", obj.filename);
        return;
      }

      if(obj.type === "alert"){
        console.log("Alert:", obj);
        // forward to android clients
        broadcastToAndroid(obj);
        return;
      }

      if(obj.type === "command"){
        // command from android -> forward to target esp
        const target = obj.target;
        const esp = findEspByDevice(target);
        if(esp){
          if(esp.readyState === WebSocket.OPEN) {
            esp.send(JSON.stringify(obj));
            console.log("Forwarded command to", target, obj.command);
          }
        } else {
          console.log("Target esp not found for command:", target);
        }
        return;
      }

      // generic: broadcast to android
      // console.log("Received JSON:", obj);
    } catch(e){
      console.error("Error handling message:", e);
    }
  });

  ws.on('close', () => {
    console.log('WS closed');
    androidClients.delete(ws);
    espClients.delete(ws);
    pendingBinary.delete(ws);
  });

  ws.on('error', (err) => {
    console.error('WS error', err);
    androidClients.delete(ws);
    espClients.delete(ws);
    pendingBinary.delete(ws);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`HTTP+WS server listening on port ${PORT}`);
});
