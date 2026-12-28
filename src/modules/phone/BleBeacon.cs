using System;
using System.Globalization;
using System.Net;
using Windows.Devices.Bluetooth.Advertisement;
using Windows.Storage.Streams;

// DeskPilot phone beacon: only a public endpoint (IP/port/protocol), never keys or certificates.
internal static class DeskPilotBleBeacon {
    private static BluetoothLEAdvertisementPublisher publisher;

    private static int Main(string[] args) {
        if (args.Length < 4) {
            Console.Error.WriteLine("usage: DeskPilotBleBeacon.exe <ipv4> <port> <https 0|1> <instance hex>");
            return 2;
        }
        try {
            byte[] address = IPAddress.Parse(args[0]).GetAddressBytes();
            if (address.Length != 4) return 2;
            int port = Int32.Parse(args[1], CultureInfo.InvariantCulture);
            bool https = args[2] == "1" || String.Equals(args[2], "https", StringComparison.OrdinalIgnoreCase);
            uint instance = UInt32.Parse(args[3], NumberStyles.HexNumber, CultureInfo.InvariantCulture);
            if (port <= 0 || port > 65535) return 2;

            byte[] payload = new byte[14];
            payload[0] = 0x44; // D
            payload[1] = 0x50; // P
            payload[2] = 1;    // payload version
            payload[3] = (byte)(https ? 1 : 0);
            payload[4] = (byte)(port & 0xFF);
            payload[5] = (byte)((port >> 8) & 0xFF);
            Array.Copy(address, 0, payload, 6, 4);
            payload[10] = (byte)(instance & 0xFF);
            payload[11] = (byte)((instance >> 8) & 0xFF);
            payload[12] = (byte)((instance >> 16) & 0xFF);
            payload[13] = (byte)((instance >> 24) & 0xFF);

            DataWriter writer = new DataWriter();
            writer.WriteBytes(payload);
            publisher = new BluetoothLEAdvertisementPublisher();
            publisher.Advertisement.ManufacturerData.Add(new BluetoothLEManufacturerData(0xFFFF, writer.DetachBuffer()));
            publisher.Start();
            System.Threading.Thread.Sleep(500);
            Console.WriteLine("STATUS " + publisher.Status);
            Console.Out.Flush();
            if (publisher.Status != BluetoothLEAdvertisementPublisherStatus.Started) return 1;

            Console.CancelKeyPress += delegate { Stop(); };
            AppDomain.CurrentDomain.ProcessExit += delegate { Stop(); };
            // DeskPilot writes "stop" or closes stdin; killing the process also releases the advertiser.
            while (Console.In.ReadLine() != null) { }
            Stop();
            return 0;
        } catch (Exception e) {
            Console.WriteLine("ERROR " + e.Message);
            Console.Out.Flush();
            return 1;
        }
    }

    private static void Stop() {
        try { if (publisher != null) publisher.Stop(); } catch { }
    }
}
