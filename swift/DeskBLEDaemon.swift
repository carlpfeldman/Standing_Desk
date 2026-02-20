import Foundation
import CoreBluetooth

struct CliArgs {
    var deviceName: String?
    var peripheralUUID: UUID?
    var serviceUUID: CBUUID
    var commandCharUUID: CBUUID

    static func parse() throws -> CliArgs {
        var dict: [String: String] = [:]
        let args = Array(CommandLine.arguments.dropFirst())
        var i = 0
        while i < args.count {
            let key = args[i]
            if key.hasPrefix("--") {
                if i + 1 >= args.count {
                    throw NSError(domain: "DeskBLEDaemon", code: 2, userInfo: [NSLocalizedDescriptionKey: "Missing value for \(key)"])
                }
                dict[String(key.dropFirst(2))] = args[i + 1]
                i += 2
            } else {
                i += 1
            }
        }

        guard let service = dict["service"], !service.isEmpty else {
            throw NSError(domain: "DeskBLEDaemon", code: 2, userInfo: [NSLocalizedDescriptionKey: "--service is required"])
        }
        guard let commandChar = dict["command-char"], !commandChar.isEmpty else {
            throw NSError(domain: "DeskBLEDaemon", code: 2, userInfo: [NSLocalizedDescriptionKey: "--command-char is required"])
        }

        let uuid = dict["peripheral-uuid"].flatMap { UUID(uuidString: $0) }

        return CliArgs(
            deviceName: dict["device-name"],
            peripheralUUID: uuid,
            serviceUUID: CBUUID(string: try normalizedUUIDString(service)),
            commandCharUUID: CBUUID(string: try normalizedUUIDString(commandChar))
        )
    }

    private static func normalizedUUIDString(_ raw: String) throws -> String {
        let cleaned = raw.replacingOccurrences(of: "-", with: "").lowercased()
        if cleaned.count == 4 || cleaned.count == 8 {
            return cleaned
        }
        if cleaned.count == 32 {
            let p1 = cleaned.prefix(8)
            let p2 = cleaned.dropFirst(8).prefix(4)
            let p3 = cleaned.dropFirst(12).prefix(4)
            let p4 = cleaned.dropFirst(16).prefix(4)
            let p5 = cleaned.dropFirst(20).prefix(12)
            return "\(p1)-\(p2)-\(p3)-\(p4)-\(p5)"
        }
        throw NSError(domain: "DeskBLEDaemon", code: 2, userInfo: [NSLocalizedDescriptionKey: "Invalid UUID format: \(raw)"])
    }
}

struct PendingCommand {
    let rawHex: String
    let data: Data
}

final class DeskDaemon: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private let args: CliArgs
    private let bleQueue = DispatchQueue(label: "linak.ble.daemon")

    private var central: CBCentralManager!
    private var peripheral: CBPeripheral?
    private var commandChar: CBCharacteristic?
    private var readyEmitted = false

    private var commandQueue: [PendingCommand] = []
    private var awaitingWriteResponse = false

    init(args: CliArgs) {
        self.args = args
        super.init()
    }

    func start() {
        central = CBCentralManager(delegate: self, queue: bleQueue)
        startInputLoop()
    }

    private func startInputLoop() {
        DispatchQueue.global(qos: .userInitiated).async {
            while let line = readLine(strippingNewline: true) {
                self.handleInput(line)
            }
            exit(0)
        }
    }

    private func handleInput(_ line: String) {
        if line == "PING" {
            print("##PONG")
            fflush(stdout)
            return
        }

        guard line.hasPrefix("CMD ") else {
            print("##ERR Invalid input. Expected: CMD <hex>")
            fflush(stdout)
            return
        }

        let rawHex = String(line.dropFirst(4)).trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let data = try Self.decodeHex(rawHex)
            bleQueue.async {
                self.commandQueue.append(PendingCommand(rawHex: rawHex, data: data))
                self.processQueue()
            }
        } catch {
            print("##ERR \(error.localizedDescription)")
            fflush(stdout)
        }
    }

    private func processQueue() {
        guard !awaitingWriteResponse else {
            return
        }
        guard let command = commandQueue.first else {
            return
        }
        guard let peripheral, let commandChar else {
            ensureConnected()
            return
        }

        let writeType: CBCharacteristicWriteType = commandChar.properties.contains(.writeWithoutResponse) ? .withoutResponse : .withResponse

        if writeType == .withResponse {
            awaitingWriteResponse = true
        }

        peripheral.writeValue(command.data, for: commandChar, type: writeType)

        if writeType == .withoutResponse {
            _ = commandQueue.removeFirst()
            print("##OK \(command.rawHex)")
            fflush(stdout)
            processQueue()
        }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            ensureConnected()
        case .unsupported:
            print("##LOG Bluetooth unsupported")
        case .unauthorized:
            print("##LOG Bluetooth unauthorized")
        case .poweredOff:
            print("##LOG Bluetooth powered off")
        default:
            break
        }
        fflush(stdout)
    }

    private func ensureConnected() {
        guard central.state == .poweredOn else {
            return
        }

        if let peripheral, peripheral.state == .connected || peripheral.state == .connecting {
            return
        }

        if let id = args.peripheralUUID {
            let retrieved = central.retrievePeripherals(withIdentifiers: [id])
            if let first = retrieved.first {
                connect(first)
                return
            }
        }

        let connected = central.retrieveConnectedPeripherals(withServices: [args.serviceUUID])
        if let matched = connected.first(where: { self.nameMatches($0.name) }) ?? connected.first {
            connect(matched)
            return
        }

        central.scanForPeripherals(withServices: [args.serviceUUID], options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
        print("##LOG Scanning filtered service \(args.serviceUUID.uuidString)")
        fflush(stdout)

        bleQueue.asyncAfter(deadline: .now() + 6.0) {
            guard self.peripheral == nil || self.peripheral?.state != .connected else {
                return
            }
            if self.central.isScanning {
                self.central.stopScan()
            }
            self.central.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
            print("##LOG Falling back to full scan")
            fflush(stdout)
        }
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String : Any], rssi RSSI: NSNumber) {
        guard isCandidate(peripheral, advertisementData: advertisementData) else {
            return
        }

        print("##LOG Discovered \(peripheral.name ?? "(no name)") id=\(peripheral.identifier.uuidString) rssi=\(RSSI)")
        fflush(stdout)
        central.stopScan()
        connect(peripheral)
    }

    private func isCandidate(_ peripheral: CBPeripheral, advertisementData: [String: Any]) -> Bool {
        if let expectedID = args.peripheralUUID {
            return peripheral.identifier == expectedID
        }

        let advertisedServices = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID]) ?? []
        if advertisedServices.contains(args.serviceUUID) && nameMatches(peripheral.name) {
            return true
        }

        return nameMatches(peripheral.name)
    }

    private func connect(_ peripheral: CBPeripheral) {
        self.peripheral = peripheral
        self.commandChar = nil
        peripheral.delegate = self
        central.connect(peripheral, options: nil)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        print("##LOG Connected \(peripheral.name ?? peripheral.identifier.uuidString)")
        fflush(stdout)
        peripheral.discoverServices([args.serviceUUID])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        print("##LOG Connect failed: \(error?.localizedDescription ?? "unknown")")
        fflush(stdout)
        self.peripheral = nil
        self.commandChar = nil
        ensureConnected()
    }

    func centralManager(_ central: CBCentralManager, didDisconnectPeripheral peripheral: CBPeripheral, error: Error?) {
        print("##LOG Disconnected")
        fflush(stdout)
        self.peripheral = nil
        self.commandChar = nil
        awaitingWriteResponse = false
        ensureConnected()
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        if let error {
            print("##LOG Service discovery failed: \(error.localizedDescription)")
            fflush(stdout)
            central.cancelPeripheralConnection(peripheral)
            return
        }

        guard let service = peripheral.services?.first(where: { $0.uuid == args.serviceUUID }) else {
            print("##LOG Target service not found")
            fflush(stdout)
            central.cancelPeripheralConnection(peripheral)
            return
        }

        peripheral.discoverCharacteristics([args.commandCharUUID], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        if let error {
            print("##LOG Characteristic discovery failed: \(error.localizedDescription)")
            fflush(stdout)
            central.cancelPeripheralConnection(peripheral)
            return
        }

        guard let characteristic = service.characteristics?.first(where: { $0.uuid == args.commandCharUUID }) else {
            print("##LOG Command characteristic not found")
            fflush(stdout)
            central.cancelPeripheralConnection(peripheral)
            return
        }

        commandChar = characteristic
        if !readyEmitted {
            readyEmitted = true
            print("##READY")
            fflush(stdout)
        }
        processQueue()
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        let cmd = commandQueue.isEmpty ? nil : commandQueue.removeFirst()
        awaitingWriteResponse = false

        if let error {
            print("##ERR Write failed: \(error.localizedDescription)")
            fflush(stdout)
            if cmd != nil {
                // drop failed command and continue
            }
            processQueue()
            return
        }

        if let cmd {
            print("##OK \(cmd.rawHex)")
            fflush(stdout)
        }
        processQueue()
    }

    private func nameMatches(_ name: String?) -> Bool {
        guard let expected = args.deviceName, !expected.isEmpty else {
            return true
        }
        guard let name else {
            return false
        }
        return name.lowercased().contains(expected.lowercased())
    }

    private static func decodeHex(_ hex: String) throws -> Data {
        let cleaned = hex.replacingOccurrences(of: " ", with: "").replacingOccurrences(of: "0x", with: "")
        guard cleaned.count % 2 == 0 else {
            throw NSError(domain: "DeskBLEDaemon", code: 2, userInfo: [NSLocalizedDescriptionKey: "Hex command must have even length"])
        }

        var data = Data(capacity: cleaned.count / 2)
        var index = cleaned.startIndex
        while index < cleaned.endIndex {
            let next = cleaned.index(index, offsetBy: 2)
            let byteString = cleaned[index..<next]
            guard let byte = UInt8(byteString, radix: 16) else {
                throw NSError(domain: "DeskBLEDaemon", code: 2, userInfo: [NSLocalizedDescriptionKey: "Invalid hex byte: \(byteString)"])
            }
            data.append(byte)
            index = next
        }
        return data
    }
}

do {
    let args = try CliArgs.parse()
    let daemon = DeskDaemon(args: args)
    daemon.start()
    RunLoop.current.run()
} catch {
    fputs("##ERR \(error.localizedDescription)\n", stderr)
    exit(1)
}
