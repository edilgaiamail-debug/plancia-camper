import os, json, time, hmac, hashlib, asyncio, logging, struct, threading, secrets
from aiohttp import web, ClientSession
import paho.mqtt.client as mqtt

logging.basicConfig(level=logging.INFO)
log = logging.getLogger("fossibot")

SPACE_ID = "mp-6c382a98-49b8-40ba-b761-645d83e8ee74"
CLIENT_SECRET = "5rCEdl/nx7IgViBe4QYRiQ=="
API_URL = "https://api.next.bspapp.com/client"
MQTT_BROKER = "mqtt.sydpower.com"
MQTT_PORT = 8083
CLIENT_INFO = {"PLATFORM":"app","OS":"android","APPID":"__UNI__55F5E7F","DEVICEID":"621DF9EDD14684453E5099DCF6B8D26B","channel":"google","scene":1001,"uniPlatform":"app","browserName":"chrome","deviceBrand":"google","appId":"__UNI__55F5E7F","appWgtVersion":"1.5.9","osVersion":"16","romName":"Android","deviceModel":"sdk_gphone64_arm64","browserVersion":"145.0.7632.120","deviceType":"phone","deviceId":"621DF9EDD14684453E5099DCF6B8D26B","ua":"Mozilla/5.0 (Linux; Android 16; sdk_gphone64_arm64)","appName":"BrightEMS","uniRuntimeVersion":"5.01","romVersion":"16","appVersion":"1.5.9","osName":"android","appVersionCode":159,"appLanguage":"en","uniCompilerVersion":"5.01","locale":"en","LOCALE":"en"}

DATA = {"connected": False, "online": False, "updated_at": None}
mqtt_client = None
poller_started = False
device_id = None
uni_token = None
user_id = None

def sign(data):
    s = "&".join(f"{k}={data[k]}" for k in sorted(data) if data[k])
    return hmac.new(CLIENT_SECRET.encode(), s.encode(), hashlib.md5).hexdigest()

async def api_call(session, method, params, token=None):
    ts = int(time.time()*1000)
    body = {"method":method,"params":params,"spaceId":SPACE_ID,"timestamp":ts}
    headers = {"Content-Type":"application/json","User-Agent":"Mozilla/5.0 (Linux; Android 16; sdk_gphone64_arm64)"}
    if token:
        body["token"] = token
        headers["x-basement-token"] = token
    headers["x-serverless-sign"] = sign(body)
    async with session.post(API_URL,json=body,headers=headers,timeout=30) as resp:
        resp.raise_for_status()
        return await resp.json()

async def invoke(session, url, data=None):
    global uni_token
    anon = await api_call(session,"serverless.auth.user.anonymousAuthorize","{}")
    access = anon.get("data",{}).get("accessToken")
    if not access: raise RuntimeError("Fossibot anonymous authorization failed")
    args = {"functionTarget":"router","functionArgs":{"$url":url,"data":{"locale":"en",**(data or {})},"clientInfo":CLIENT_INFO}}
    if uni_token: args["functionArgs"]["uniIdToken"] = uni_token
    return await api_call(session,"serverless.function.runtime.invoke",json.dumps(args),access)

async def startup():
    global device_id, uni_token, user_id, mqtt_client
    email, password = os.getenv("FOSSIBOT_EMAIL"), os.getenv("FOSSIBOT_PASSWORD")
    if not email or not password:
        log.warning("FOSSIBOT_EMAIL / FOSSIBOT_PASSWORD not configured")
        return
    async with ClientSession() as session:
        login = await invoke(session,"user/pub/login",{"username":email,"password":password})
        info = login.get("data",{})
        uni_token = info.get("token")
        user_id = (info.get("userInfo") or {}).get("_id")
        if not uni_token or not user_id:
            raise RuntimeError("Fossibot login failed; check account credentials")
        listing = await invoke(session,"client/device/kh/getList_v2",{"pageIndex":1,"pageSize":10,"isForce":True})
        rows = listing.get("data",{}).get("rows",[])
        if not rows: raise RuntimeError("No Fossibot device found in account")
        wanted = os.getenv("FOSSIBOT_DEVICE_ID","").replace(":","").lower()
        chosen = next((x for x in rows if wanted and x.get("device_id","").replace(":","").lower()==wanted), rows[0])
        device_id = chosen.get("device_id","").replace(":","")
        # Current BrightEMS cloud API uses getAccessToken2 with a per-user MD5 signature.
        timestamp = int(time.time() * 1000)
        api_secret = user_id[timestamp % 10:]
        mqtt_sign = hashlib.md5(f"timestamp={timestamp}&api_secret={api_secret}".encode()).hexdigest()
        creds = await invoke(session,"common/emqx.getAccessToken2",{
            "sign": mqtt_sign,
            "timestamp": timestamp,
            "timezoneOffset": 0,
            "device_id": chosen.get("device_id","")
        })
        mqtt_data = creds.get("data",{})
        if not isinstance(mqtt_data, dict) or not mqtt_data.get("access_token"):
            log.error("MQTT credential API failed; response keys: %s", sorted(creds.keys()) if isinstance(creds,dict) else type(creds).__name__)
            raise RuntimeError("Fossibot MQTT credentials unavailable from getAccessToken2")
        mqtt_token = mqtt_data["access_token"]
        # Match the current BrightEMS connector authentication scheme.
        client_timestamp = int(time.time() * 1000)
        client_secret = user_id[client_timestamp % 10:]
        client_hash = hashlib.md5(f"timestamp={client_timestamp}&api_secret={client_secret}".encode()).hexdigest()
        mqtt_client_id = f"client_{user_id}_{client_hash}_{client_timestamp}"
        mqtt_client = mqtt.Client(client_id=mqtt_client_id,clean_session=True,transport="websockets",protocol=mqtt.MQTTv311)
        mqtt_client.username_pw_set(mqtt_token,"client123")
        mqtt_client.ws_set_options(path="/mqtt")
        mqtt_client.on_connect = on_connect
        mqtt_client.on_message = on_message
        mqtt_client.on_disconnect = on_disconnect
        host = mqtt_data.get("mqtt_host",MQTT_BROKER)
        mqtt_client.connect(host,MQTT_PORT,60)
        mqtt_client.loop_start()
        log.info("Fossibot MQTT connection started for %s", device_id)

def crc16(data):
    crc=0xFFFF
    for b in data:
        crc ^= b
        for _ in range(8):
            crc=(crc>>1)^0xA001 if crc&1 else crc>>1
    return crc

def read_request(fc,count):
    b=struct.pack(">BBHH",17,fc,0,count)
    return b+struct.pack(">H",crc16(b))

REGS={0:"dcChargePower",2:"acChargePower",3:"pv1ChargePower",4:"pv2ChargePower",5:"pv3ChargePower",6:"pv4ChargePower",7:"acGridPower",12:"acOutputPower",19:"batteryVoltage",20:"totalOutputPower",31:"mainBatteryRaw",39:"usbOutputPower",52:"ambientTemp",56:"batterySOCx10",61:"pvChargeEnergyToday",78:"totalDcDischargePower"}
def parse(payload):
    if len(payload)<8: return
    fc=payload[1] if payload[1]<=128 else payload[1]-128
    if fc not in (3,4): return
    start=(payload[2]<<8)|payload[3]; count=(payload[4]<<8)|payload[5]
    if len(payload)<count*2+8: return
    if crc16(payload[:-2]) != ((payload[-2]<<8)|payload[-1]): return
    vals=[(payload[6+i*2]<<8)|payload[7+i*2] for i in range(count)]
    # Registro 41, bit 11: uscite 220 V accese
    if fc==4 and start<=41<start+len(vals): DATA["ac_on"]=bool(vals[41-start] & 2048)
    names={}
    for i,v in enumerate(vals):
        if start+i in REGS: names[REGS[start+i]]=v
    if fc==4:
        if "batterySOCx10" in names: DATA["soc"]=names["batterySOCx10"]/10
        if "batteryVoltage" in names: DATA["voltage"]=names["batteryVoltage"]/10
        pv=max(names.get(k,0) for k in ("pv1ChargePower","pv2ChargePower","pv3ChargePower","pv4ChargePower"))
        charge=pv+sum(names.get(k,0) for k in ("dcChargePower","acChargePower","acGridPower"))
        output=max(names.get("totalOutputPower",0),names.get("acOutputPower",0)+names.get("totalDcDischargePower",0)+names.get("usbOutputPower",0))
        log.info("Fossibot input registers: dc=%s ac=%s grid=%s pv1=%s pv2=%s pv3=%s pv4=%s",
                 names.get("dcChargePower"), names.get("acChargePower"), names.get("acGridPower"),
                 names.get("pv1ChargePower"), names.get("pv2ChargePower"), names.get("pv3ChargePower"), names.get("pv4ChargePower"))
        DATA.update(solar_w=pv, input_w=charge, output_w=output, ambient_temp=names.get("ambientTemp",0)/10 if "ambientTemp" in names else None)
    DATA["updated_at"]=int(time.time())

def request_readings(client):
    if not client.is_connected() or not device_id:
        return
    topic = f"{device_id}/client/request/data"
    client.publish(topic, read_request(4,79), 0)
    client.publish(topic, read_request(3,86), 0)

def ac_request(on):
    # Scrittura del solo registro 26 (uscite 220 V)
    b=struct.pack(">BBHH",17,6,26,1 if on else 0)
    return b+struct.pack(">H",crc16(b))

def polling_loop(client):
    # Ask the power station for fresh readings periodically so updated_at
    # reflects new telemetry, not merely repeated HTTP page refreshes.
    while client.is_connected():
        time.sleep(30)
        try:
            request_readings(client)
        except Exception as exc:
            log.warning("Fossibot periodic poll failed: %s", type(exc).__name__)

def on_connect(client,userdata,flags,rc):
    global poller_started
    if rc: log.error("MQTT connection error %s",rc); return
    DATA["connected"]=True
    log.info("MQTT connected successfully; subscribing to Fossibot responses")
    client.subscribe([(f"{device_id}/device/response/state",0),(f"{device_id}/device/response/client/+",0)])
    request_readings(client)
    if not poller_started:
        poller_started = True
        threading.Thread(target=polling_loop, args=(client,), daemon=True).start()
        log.info("Fossibot periodic telemetry polling started (30s)")

def on_disconnect(client,userdata,rc):
    DATA["connected"]=False
    DATA["online"]=False
    log.warning("MQTT disconnected (%s)",rc)

def on_message(client,userdata,msg):
    log.info("MQTT message received topic=%s payload_bytes=%s", msg.topic, len(msg.payload))
    if msg.topic.endswith("/device/response/state"):
        DATA["online"]=msg.payload.decode(errors="ignore").strip()=="1"
        log.info("Fossibot online state updated: %s", DATA["online"])
        return
    if "/device/response/client/" in msg.topic:
        before = DATA.get("updated_at")
        parse(bytes(msg.payload))
        if DATA.get("updated_at") != before:
            log.info("Fossibot telemetry parsed: soc=%s input_w=%s output_w=%s", DATA.get("soc"), DATA.get("input_w"), DATA.get("output_w"))

async def health(request):
    return web.json_response({"ok":True,"mqtt_connected":DATA["connected"]})

async def readings(request):
    key=os.getenv("BRIDGE_API_KEY","")
    supplied=request.headers.get("Authorization","").removeprefix("Bearer ")
    if not key or not hmac.compare_digest(key,supplied):
        raise web.HTTPUnauthorized()
    return web.json_response(DATA)

async def set_ac(request):
    key=os.getenv("BRIDGE_API_KEY","")
    supplied=request.headers.get("Authorization","").removeprefix("Bearer ")
    if not key or not hmac.compare_digest(key,supplied):
        raise web.HTTPUnauthorized()
    try: on=(await request.json()).get("on")
    except Exception: on=None
    if not isinstance(on,bool):
        return web.json_response({"error":"on deve essere true o false"},status=400)
    client=mqtt_client
    if not client or not client.is_connected() or not device_id:
        return web.json_response({"error":"Fossibot non collegata"},status=503)
    client.publish(f"{device_id}/client/request/data", ac_request(on), 1)
    log.info("Fossibot AC output command: %s", on)
    threading.Timer(2, request_readings, args=(client,)).start()
    return web.json_response({"sent":True})

async def on_startup(app):
    asyncio.create_task(startup())

app=web.Application()
app.router.add_get("/health",health)
app.router.add_get("/api/fossibot",readings)
app.router.add_post("/api/fossibot/ac",set_ac)
app.on_startup.append(on_startup)
web.run_app(app,host="0.0.0.0",port=int(os.getenv("PORT","8080")))
