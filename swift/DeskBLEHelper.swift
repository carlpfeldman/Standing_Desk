import Foundation
import CoreBluetooth

struct CliArgs {
    var deviceName: String?
    var peripheralUUID: UUID?
    var serviceUUID: CBUUID
    var commandCharUUID: CBUUID
    var commandHex: String
    var timeoutSec: TimeInterval

    static func parse() throws -> CliArgs {
        var dict: [String: String] = [:]
        let args = Array(CommandLine.arguments.dropFirst())
        var i = 0
        while i < args.count {
            let key = args[i]
            if key.hasPrefix("--") {
                if i + 1 >= args.count {
                    throw NSError(domain: "DeskBLEHelper", code: 2, userInfo: [NSLocalizedDescriptionKey: "Missing value for \(key)"])
                }
                dict[String(key.dropFirst(2))] = args[i + 1]
                i += 2
            } else {
                i += 1
            }
        }

        guard let service = dict["service"], !service.isEmpty else {
            throw NSError(domain: "DeskBLEHelper", code: 2, userInfo: [NSLocalizedDescriptionKey: "--service is required"])
        }
        guard let commandChar = dict["command-char"], !commandChar.isEmpty else {
            throw NSError(domain: "DeskBLEHelper", code: 2, userInfo: [NSLocalizedDescriptionKey: "--command-char is required"])
        }
        guard let hex = dict["command"], !hex.isEmpty else {
            throw NSError(domain: "DeskBLEHelper", code: 2, userInfo: [NSLocalizedDescriptionKey: "--command is required"])
        }

        let uuid = dict["peripheral-uuid"].flatMap { UUID(uuidString: $0) }
        let timeoutSec = TimeInterval(dict["timeout"] ?? "25") ?? 25

        return CliArgs(
            deviceName: dict["device-name"],
            peripheralUUID: uuid,
            serviceUUID: CBUUID(string: try normalizedUUIDString(service)),
            commandCharUUID: CBUUID(string: try normalizedUUIDString(commandChar)),
            commandHex: hex,
            timeoutSec: timeoutSec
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
        throw NSError(
            domain: "DeskBLEHelper",
            code: 2,
            userInfo: [NSLocalizedDescriptionKey: "Invalid UUID format: \(raw)"]
        )
    }
}

final class DeskRunner: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private let args: CliArgs
    private let commandData: Data
    private let semaphore = DispatchSemaphore(value: 0)
    private let bleQueue = DispatchQueue(label: "linak.ble.queue")

    private var central: CBCentralManager!
    private var peripheral: CBPeripheral?
    private var resultError: Error?
    private var completed = false

    init(args: CliArgs) throws {
        self.args = args
        self.commandData = try DeskRunner.decodeHex(args.commandHex)
        super.init()
    }

    func run() throws {
        central = CBCentralManager(delegate: self, queue: bleQueue)

        let deadline = DispatchTime.now() + args.timeoutSec
        if semaphore.wait(timeout: deadline) == .timedOut {
            throw NSError(domain: "DeskBLEHelper", code: 1, userInfo: [NSLocalizedDescriptionKey: "Timed out waiting for BLE operation"])
        }

        if let resultError {
            throw resultError
        }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        switch central.state {
        case .poweredOn:
            startFlow()
        case .unsupported:
            fail("Bluetooth unsupported on this Mac")
        case .unauthorized:
            fail("Bluetooth unauthorized for this process")
        case .poweredOff:
            fail("Bluetooth is powered off")
        case .resetting:
            break
        case .unknown:
            break
        @unknown default:
            fail("Unknown CoreBluetooth state")
        }
    }

    private func startFlow() {
        if let id = args.peripheralUUID {
            let retrieved = central.retrievePeripherals(withIdentifiers: [id])
            if let first = retrieved.first {
                print("Using retrieved peripheral UUID \(id.uuidString)")
                connect(first)
                return
            }
        }

        let connected = central.retrieveConnectedPeripherals(withServices: [args.serviceUUID])
        if let matched = connected.first(where: { self.nameMatches($0.name) }) ?? connected.first {
            print("Using already-connected peripheral \(matched.identifier.uuidString)")
            connect(matched)
            return
        }

        startFilteredScan()

        let fallbackDelay = min(8.0, max(2.0, args.timeoutSec / 3.0))
        bleQueue.asyncAfter(deadline: .now() + fallbackDelay) { [weak self] in
            guard let self else { return }
            guard !self.completed, self.peripheral == nil else { return }

            if self.central.isScanning {
                self.central.stopScan()
            }
            print("No filtered match yet. Falling back to full scan...")
            self.central.scanForPeripherals(withServices: nil, options: [CBCentralManagerScanOptionAllowDuplicatesKey: false])
        }
    }

    private func startFilteredScan() {
        print("Scanning for service \(args.serviceUUID.uuidString)...")
        central.scanForPeripherals(
            withServices: [args.serviceUUID],
            options: [CBCentralManagerScanOptionAllowDuplicatesKey: false]
        )
    }

    func centralManager(_ central: CBCentralManager, didDiscover peripheral: CBPeripheral, advertisementData: [String : Any], rssi RSSI: NSNumber) {
        if !isCandidate(peripheral, advertisementData: advertisementData) {
            return
        }

        print("Discovered \(peripheral.name ?? "(no name)") id=\(peripheral.identifier.uuidString) rssi=\(RSSI)")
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

        if nameMatches(peripheral.name) {
            return true
        }

        return false
    }

    private func connect(_ peripheral: CBPeripheral) {
        self.peripheral = peripheral
        peripheral.delegate = self
        central.connect(peripheral, options: nil)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        print("Connected \(peripheral.name ?? peripheral.identifier.uuidString)")
        peripheral.discoverServices([args.serviceUUID])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        fail("Failed to connect: \(error?.localizedDescription ?? "unknown error")")
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        if let error {
            fail("Service discovery failed: \(error.localizedDescription)")
            return
        }

        guard let service = peripheral.services?.first(where: { $0.uuid == args.serviceUUID }) else {
            fail("Target service \(args.serviceUUID.uuidString) not found")
            return
        }

        peripheral.discoverCharacteristics([args.commandCharUUID], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        if let error {
            fail("Characteristic discovery failed: \(error.localizedDescription)")
            return
        }

        guard let characteristic = service.characteristics?.first(where: { $0.uuid == args.commandCharUUID }) else {
            fail("Command characteristic \(args.commandCharUUID.uuidString) not found")
            return
        }

        let writeType: CBCharacteristicWriteType = characteristic.properties.contains(.writeWithoutResponse) ? .withoutResponse : .withResponse
        peripheral.writeValue(commandData, for: characteristic, type: writeType)

        if writeType == .withoutResponse {
            succeed()
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didWriteValueFor characteristic: CBCharacteristic, error: Error?) {
        if let error {
            fail("Write failed: \(error.localizedDescription)")
            return
        }
        succeed()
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

    private func succeed() {
        cleanupAndSignal()
    }

    private func fail(_ message: String) {
        resultError = NSError(domain: "DeskBLEHelper", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
        cleanupAndSignal()
    }

    private func cleanupAndSignal() {
        if completed {
            return
        }
        completed = true

        if central != nil, central.isScanning {
            central.stopScan()
        }

        if let peripheral, central != nil {
            if peripheral.state == .connected || peripheral.state == .connecting {
                central.cancelPeripheralConnection(peripheral)
            }
        }

        semaphore.signal()
    }

    private static func decodeHex(_ hex: String) throws -> Data {
        let cleaned = hex.replacingOccurrences(of: " ", with: "").replacingOccurrences(of: "0x", with: "")
        guard cleaned.count % 2 == 0 else {
            throw NSError(domain: "DeskBLEHelper", code: 2, userInfo: [NSLocalizedDescriptionKey: "Hex command must have even length"])
        }

        var data = Data(capacity: cleaned.count / 2)
        var index = cleaned.startIndex
        while index < cleaned.endIndex {
            let next = cleaned.index(index, offsetBy: 2)
            let byteString = cleaned[index..<next]
            guard let byte = UInt8(byteString, radix: 16) else {
                throw NSError(domain: "DeskBLEHelper", code: 2, userInfo: [NSLocalizedDescriptionKey: "Invalid hex byte: \(byteString)"])
            }
            data.append(byte)
            index = next
        }
        return data
    }
}

do {
    let args = try CliArgs.parse()
    let runner = try DeskRunner(args: args)
    try runner.run()
    exit(0)
} catch {
    fputs("DeskBLEHelper error: \(error.localizedDescription)\n", stderr)
    exit(1)
}
