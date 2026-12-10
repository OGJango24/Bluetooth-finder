import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  FlatList,
  PermissionsAndroid,
  Platform,
  Alert,
  SafeAreaView,
} from 'react-native';
import { BleManager, Device } from 'react-native-ble-plx';
import * as FileSystem from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import AsyncStorage from '@react-native-async-storage/async-storage';

interface ScannedDevice {
  id: string;
  name: string;
  rssi: number | null;
  isAudioLikely: boolean;
  lastSeen: string;
  serviceUUIDs: string[];
}

const AUDIO_KEYWORDS = [
  'headset', 'earbud', 'pods', 'liberty', 'soundcore', 'sony', 'bose',
  'jbl', 'beats', 'sennheiser', 'htc', 'audio', 'speaker', 'buds', 'airpods'
];

// Standard Bluetooth Audio & Battery GATT UUIDs (16-bit short forms)
const AUDIO_UUID_HINTS = ['110b', '1108', '111e', '184e', '1853', 'fdaf'];

const STORAGE_KEY = '@saved_bt_devices';

export default function App() {
  const managerRef = useRef<BleManager | null>(null);
  const [isScanning, setIsScanning] = useState(false);
  const [devices, setDevices] = useState<Record<string, ScannedDevice>>({});
  const [savedIds, setSavedIds] = useState<string[]>([]);
  const [filter, setFilter] = useState<'ALL' | 'AUDIO' | 'SAVED'>('ALL');

  useEffect(() => {
    managerRef.current = new BleManager();
    loadSavedDevices();

    return () => {
      managerRef.current?.stopDeviceScan();
      managerRef.current?.destroy();
    };
  }, []);

  const loadSavedDevices = async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed: ScannedDevice[] = JSON.parse(raw);
        setSavedIds(parsed.map((d) => d.id));
        const map: Record<string, ScannedDevice> = {};
        parsed.forEach((d) => (map[d.id] = d));
        setDevices((prev) => ({ ...map, ...prev }));
      }
    } catch (e) {
      console.error('Failed to load saved devices', e);
    }
  };

  const toggleSaveDevice = async (device: ScannedDevice) => {
    const exists = savedIds.includes(device.id);
    const updatedIds = exists
      ? savedIds.filter((id) => id !== device.id)
      : [...savedIds, device.id];

    setSavedIds(updatedIds);

    const savedObjects = updatedIds
      .map((id) => devices[id])
      .filter(Boolean);

    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(savedObjects));
  };

  const requestAndroidPermissions = async (): Promise<boolean> => {
    if (Platform.OS !== 'android') return true;

    if (Platform.Version >= 31) {
      const result = await PermissionsAndroid.requestMultiple([
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_SCAN,
        PermissionsAndroid.PERMISSIONS.BLUETOOTH_CONNECT,
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
      ]);

      return (
        result['android.permission.BLUETOOTH_SCAN'] === PermissionsAndroid.RESULTS.GRANTED &&
        result['android.permission.BLUETOOTH_CONNECT'] === PermissionsAndroid.RESULTS.GRANTED
      );
    } else {
      const granted = await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION
      );
      return granted === PermissionsAndroid.RESULTS.GRANTED;
    }
  };

  const checkIsAudioDevice = (device: Device): boolean => {
    const nameLower = (device.name || device.localName || '').toLowerCase();
    const matchesName = AUDIO_KEYWORDS.some((kw) => nameLower.includes(kw));
    const uuids = (device.serviceUUIDs || []).map((u) => u.toLowerCase());
    const matchesUuid = uuids.some((u) =>
      AUDIO_UUID_HINTS.some((hint) => u.includes(hint))
    );
    return matchesName || matchesUuid;
  };

  const toggleScan = async () => {
    if (isScanning) {
      managerRef.current?.stopDeviceScan();
      setIsScanning(false);
      return;
    }

    const hasPermission = await requestAndroidPermissions();
    if (!hasPermission) {
      Alert.alert(
        'Permissions Required',
        'Enable Nearby Devices (Bluetooth Scan & Connect) in Android settings to find headsets.'
      );
      return;
    }

    setIsScanning(true);

    managerRef.current?.startDeviceScan(null, { allowDuplicates: true }, (error, device) => {
      if (error) {
        console.warn('Scan error:', error.message);
        setIsScanning(false);
        return;
      }

      if (!device) return;
      const displayName = device.name || device.localName;
      // Skip completely unnamed background beacons unless already saved
      if (!displayName && !savedIds.includes(device.id)) return;

      setDevices((prev) => ({
        ...prev,
        [device.id]: {
          id: device.id,
          name: displayName || 'Unnamed Device',
          rssi: device.rssi,
          isAudioLikely: checkIsAudioDevice(device),
          lastSeen: new Date().toLocaleTimeString(),
          serviceUUIDs: device.serviceUUIDs || [],
        },
      }));
    });
  };

  const getSignalLabel = (rssi: number | null) => {
    if (rssi === null) return 'Offline / Saved';
    if (rssi >= -55) return `Right Here (${rssi} dBm)`;
    if (rssi >= -75) return `Near (${rssi} dBm)`;
    return `Far (${rssi} dBm)`;
  };

  const exportAndShare = async (format: 'json' | 'csv') => {
    const list = getFilteredDevices();
    if (list.length === 0) {
      Alert.alert('Nothing to Export', 'Scan or save at least one device first.');
      return;
    }

    try {
      let content = '';
      const filename = `bluetooth_devices_${Date.now()}.${format}`;
      const fileUri = `${FileSystem.cacheDirectory}${filename}`;

      if (format === 'json') {
        content = JSON.stringify(list, null, 2);
      } else {
        const header = 'Name,Device ID,RSSI (dBm),Audio Likely,Last Seen\n';
        const rows = list
          .map(
            (d) =>
              `"${d.name.replace(/"/g, '""')}","${d.id}",${d.rssi ?? 'N/A'},${d.isAudioLikely},"${d.lastSeen}"`
          )
          .join('\n');
        content = header + rows;
      }

      await FileSystem.writeAsStringAsync(fileUri, content, {
        encoding: FileSystem.EncodingType.UTF8,
      });

      await Sharing.shareAsync(fileUri, {
        mimeType: format === 'json' ? 'application/json' : 'text/csv',
        dialogTitle: 'Share Bluetooth Device List',
      });
    } catch (e) {
      Alert.alert('Export Error', 'Could not create export file.');
    }
  };

  const getFilteredDevices = () => {
    const all = Object.values(devices).sort((a, b) => (b.rssi ?? -999) - (a.rssi ?? -999));
    if (filter === 'AUDIO') return all.filter((d) => d.isAudioLikely);
    if (filter === 'SAVED') return all.filter((d) => savedIds.includes(d.id));
    return all;
  };

  const filteredList = getFilteredDevices();

  return (
    <SafeAreaView style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.title}>BT Audio Radar</Text>
        <View style={styles.exportRow}>
          <TouchableOpacity style={styles.exportBtn} onPress={() => exportAndShare('json')}>
            <Text style={styles.exportBtnText}>Share JSON</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.exportBtn} onPress={() => exportAndShare('csv')}>
            <Text style={styles.exportBtnText}>Share CSV</Text>
          </TouchableOpacity>
        </View>
      </View>

      {/* Filter Tabs */}
      <View style={styles.filterRow}>
        {(['ALL', 'AUDIO', 'SAVED'] as const).map((tab) => (
          <TouchableOpacity
            key={tab}
            style={[styles.filterPill, filter === tab && styles.filterPillActive]}
            onPress={() => setFilter(tab)}
          >
            <Text style={[styles.filterText, filter === tab && styles.filterTextActive]}>
              {tab === 'ALL' ? 'All Named' : tab === 'AUDIO' ? 'Headsets / Audio' : `Saved (${savedIds.length})`}
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* Device List */}
      <FlatList
        data={filteredList}
        keyExtractor={(item) => item.id}
        contentContainerStyle={styles.listContent}
        ListEmptyComponent={
          <Text style={styles.emptyText}>
            {isScanning ? 'Scanning airwaves for headsets & devices...' : 'Tap Start Scan below to find nearby Bluetooth gear.'}
          </Text>
        }
        renderItem={({ item }) => {
          const isSaved = savedIds.includes(item.id);
          return (
            <View style={styles.card}>
              <View style={styles.cardInfo}>
                <View style={styles.nameRow}>
                  <Text style={styles.deviceName}>{item.name}</Text>
                  {item.isAudioLikely && (
                    <View style={styles.audioBadge}>
                      <Text style={styles.audioBadgeText}>AUDIO</Text>
                    </View>
                  )}
                </View>
                <Text style={styles.deviceMeta}>ID: {item.id}</Text>
                <Text style={styles.signalText}>
                  {getSignalLabel(item.rssi)} • Seen {item.lastSeen}
                </Text>
              </View>

              <TouchableOpacity
                style={[styles.saveBtn, isSaved && styles.saveBtnActive]}
                onPress={() => toggleSaveDevice(item)}
              >
                <Text style={styles.saveBtnText}>{isSaved ? 'Saved' : 'Save'}</Text>
              </TouchableOpacity>
            </View>
          );
        }}
      />

      {/* Bottom Scan Control */}
      <TouchableOpacity
        style={[styles.scanButton, isScanning && styles.scanButtonStop]}
        onPress={toggleScan}
      >
        <Text style={styles.scanButtonText}>
          {isScanning ? 'Stop Scanning' : 'Start Bluetooth Scan'}
        </Text>
      </TouchableOpacity>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#0D0F14', paddingTop: 36 },
  header: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  title: { color: '#FFFFFF', fontSize: 22, fontWeight: '800' },
  exportRow: { flexDirection: 'row', gap: 8 },
  exportBtn: {
    backgroundColor: '#1E2430',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#2E3748',
  },
  exportBtnText: { color: '#60A5FA', fontSize: 12, fontWeight: '700' },
  filterRow: { flexDirection: 'row', paddingHorizontal: 16, gap: 8, marginBottom: 12 },
  filterPill: {
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 20,
    backgroundColor: '#161A22',
  },
  filterPillActive: { backgroundColor: '#2563EB' },
  filterText: { color: '#9CA3AF', fontSize: 13, fontWeight: '600' },
  filterTextActive: { color: '#FFFFFF' },
  listContent: { paddingHorizontal: 16, paddingBottom: 100 },
  emptyText: { color: '#6B7280', textAlign: 'center', marginTop: 60, fontSize: 15 },
  card: {
    backgroundColor: '#161A22',
    borderRadius: 12,
    padding: 14,
    marginBottom: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderWidth: 1,
    borderColor: '#232936',
  },
  cardInfo: { flex: 1, paddingRight: 10 },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 4 },
  deviceName: { color: '#F9FAFB', fontSize: 16, fontWeight: '700' },
  audioBadge: {
    backgroundColor: '#065F46',
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 4,
  },
  audioBadgeText: { color: '#34D399', fontSize: 10, fontWeight: '800' },
  deviceMeta: { color: '#6B7280', fontSize: 12, marginBottom: 4 },
  signalText: { color: '#93C5FD', fontSize: 12, fontWeight: '600' },
  saveBtn: {
    backgroundColor: '#1F2937',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 8,
  },
  saveBtnActive: { backgroundColor: '#1D4ED8' },
  saveBtnText: { color: '#FFFFFF', fontSize: 13, fontWeight: '700' },
  scanButton: {
    position: 'absolute',
    bottom: 24,
    left: 16,
    right: 16,
    backgroundColor: '#2563EB',
    paddingVertical: 16,
    borderRadius: 14,
    alignItems: 'center',
  },
  scanButtonStop: { backgroundColor: '#DC2626' },
  scanButtonText: { color: '#FFFFFF', fontSize: 16, fontWeight: '800' },
});
