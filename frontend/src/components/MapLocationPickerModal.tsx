import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Modal, Input, Button, Space, Typography, Card, Tag, Row, Col, Alert } from 'antd';
import {
  EnvironmentOutlined,
  CheckOutlined,
  InfoCircleOutlined,
} from '@ant-design/icons';
import * as maplibregl from 'maplibre-gl';
import { OPERATIONS_MAP_STYLE } from '../utils/operationsMap';
import { mapboxApi } from '../api/client';

const { Text } = Typography;

interface MapLocationPickerModalProps {
  open: boolean;
  onCancel: () => void;
  onSelectLocation: (result: { address: string; latitude: number; longitude: number }) => void;
  initialLocation?: {
    address?: string;
    latitude?: number;
    longitude?: number;
  };
  title?: string;
  countryOverview?: boolean;
}

export const MapLocationPickerModal: React.FC<MapLocationPickerModalProps> = ({
  open,
  onCancel,
  onSelectLocation,
  initialLocation,
  title = 'Chọn Vị Trí Trên Bản Đồ',
  countryOverview = false,
}) => {
  const mapContainerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markerRef = useRef<maplibregl.Marker | null>(null);
  const searchRequest = useRef<AbortController | null>(null);

  const [coords, setCoords] = useState<{ lat: number; lng: number }>({
    lat: initialLocation?.latitude ?? 21.0285,
    lng: initialLocation?.longitude ?? 105.8542,
  });
  const [address, setAddress] = useState<string>(initialLocation?.address || '');
  const addressId = useId();

  const [mapError, setMapError] = useState('');
  const [selected, setSelected] = useState(false);
  const [mapReady, setMapReady] = useState(false);
  const [searchResults, setSearchResults] = useState<Awaited<ReturnType<typeof mapboxApi.geocode>>>([]);
  const [searchMessage, setSearchMessage] = useState('');
  const [searchLoading, setSearchLoading] = useState(false);

  const setMarkerPosition = useCallback((lng: number, lat: number) => {
    if (!Number.isFinite(lng) || Math.abs(lng) > 180 || !Number.isFinite(lat) || Math.abs(lat) > 90) return;
    setCoords({ lat, lng });
    setSelected(true);
    markerRef.current?.setLngLat([lng, lat]);
  }, []);

  const initialLatitude = initialLocation?.latitude;
  const initialLongitude = initialLocation?.longitude;
  const initialAddress = initialLocation?.address ?? '';
  useEffect(() => {
    if (!open) return;

    setMapError(''); setMapReady(false);
    setSelected(Number.isFinite(initialLatitude) && Number.isFinite(initialLongitude));
    const startLng = initialLongitude ?? (countryOverview ? 106.3 : 105.8542);
    const startLat = initialLatitude ?? (countryOverview ? 16 : 21.0285);
    const zoom = initialLatitude === undefined ? (countryOverview ? 5 : 11) : 14;
    setCoords({ lat: startLat, lng: startLng });
    setAddress(initialAddress);
    setSearchResults([]); setSearchMessage(''); setSearchLoading(false);

    // Đợi Modal render DOM container xong
    const timer = setTimeout(() => {
      if (!mapContainerRef.current) return;

      if (mapRef.current) {
        mapRef.current.remove();
      }

      let map: maplibregl.Map;
      try {
        map = new maplibregl.Map({
          container: mapContainerRef.current,
          style: OPERATIONS_MAP_STYLE,
          center: [startLng, startLat],
          zoom,
        });
      } catch {
        setMapError('Không khởi tạo được bản đồ nền.');
        return;
      }

      map.on('load', () => setMapReady(true));
      map.on('error', () => setMapError('Không tải được bản đồ nền. Kiểm tra kết nối rồi mở lại bản đồ.'));

      // Tạo marker có thể kéo thả
      const el = document.createElement('div');
      el.className = 'custom-map-picker-pin';
      el.innerHTML = `
        <div style="display: flex; flex-direction: column; align-items: center; cursor: grab;">
          <div style="background: #ef4444; color: white; width: 34px; height: 34px; border-radius: 50%; display: flex; align-items: center; justify-content: center; box-shadow: 0 4px 10px rgba(239, 68, 68, 0.5); border: 2px solid white;">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"></path><circle cx="12" cy="10" r="3"></circle></svg>
          </div>
          <div style="width: 4px; height: 8px; background: #ef4444; border-radius: 2px;"></div>
        </div>
      `;

      const marker = new maplibregl.Marker({ element: el, draggable: true })
        .setLngLat([startLng, startLat])
        .addTo(map);

      marker.on('dragend', () => {
        const lngLat = marker.getLngLat();
        setMarkerPosition(lngLat.wrap().lng, lngLat.lat);
      });

      // Click vào bất kỳ điểm nào trên bản đồ để chuyển marker
      map.on('click', (e) => {
        const { lng, lat } = e.lngLat.wrap();
        setMarkerPosition(lng, lat);
      });

      map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');

      mapRef.current = map;
      markerRef.current = marker;

    }, 200);

    return () => {
      clearTimeout(timer);
      searchRequest.current?.abort();
      if (mapRef.current) {
        mapRef.current.remove();
        mapRef.current = null;
        markerRef.current = null;
      }
    };
  }, [open, initialAddress, initialLatitude, initialLongitude, setMarkerPosition, countryOverview]);

  const handleSearch = async (query: string) => {
    searchRequest.current?.abort();
    setSearchResults([]);
    if (query.trim().length < 3) {
      setSearchLoading(false);
      setSearchMessage('Nhập ít nhất 3 ký tự để tìm địa chỉ.');
      return;
    }
    const controller = new AbortController();
    searchRequest.current = controller;
    setSearchMessage('');
    setSearchLoading(true);
    try {
      const results = await mapboxApi.geocode(query, controller.signal);
      if (controller.signal.aborted) return;
      setSearchResults(results);
      if (!results.length) setSearchMessage('Không tìm thấy địa chỉ phù hợp.');
    } catch {
      if (!controller.signal.aborted) setSearchMessage('Không tìm được địa chỉ lúc này. Bạn có thể chọn vị trí trực tiếp trên bản đồ.');
    } finally {
      if (!controller.signal.aborted) setSearchLoading(false);
    }
  };

  const handleConfirm = () => {
    onSelectLocation({
      address: address.trim(),
      latitude: Number(coords.lat.toFixed(6)),
      longitude: Number(coords.lng.toFixed(6)),
    });
    onCancel();
  };

  return (
    <Modal
      title={
        <Space>
          <EnvironmentOutlined style={{ color: '#ef4444', fontSize: 18 }} />
          <span>{title}</span>
        </Space>
      }
      open={open}
      onCancel={onCancel}
      width={860}
      style={{ top: 20 }}
      footer={[
        <Button key="cancel" onClick={onCancel}>
          Hủy bỏ
        </Button>,
        <Button
          key="submit"
          type="primary"
          icon={<CheckOutlined />}
          onClick={handleConfirm}
          disabled={!selected || !mapReady || !!mapError || !address.trim()}
        >
          Xác nhận vị trí này
        </Button>,
      ]}
    >
      <div style={{ marginBottom: 12 }}>
        <Alert
          type="info"
          showIcon
          icon={<InfoCircleOutlined />}
          message={
            <span>
              <strong>Cách chọn:</strong> Tìm địa chỉ hoặc đặt ghim trên bản đồ, rồi kiểm tra tọa độ và địa chỉ trước khi xác nhận.
            </span>
          }
          style={{ marginBottom: 10 }}
        />

        {mapError && <Alert type="error" showIcon message={mapError} />}
        <Input.Search key={String(open)} aria-label="Địa chỉ tìm kiếm" placeholder="Nhập địa chỉ để tìm trên bản đồ"
          enterButton="Tìm địa chỉ" maxLength={300} loading={searchLoading} onSearch={value => void handleSearch(value)}
          style={{ marginTop: 8 }} />
        {searchMessage && <div role="status"><Text type="secondary">{searchMessage}</Text></div>}
        {searchResults.map((result, index) => (
          <div key={`${result.address}-${index}`}>
            <Button type="link" disabled={!mapReady || !!mapError} onClick={() => {
              mapRef.current?.flyTo({ center: [result.longitude, result.latitude], zoom: 15 });
              setMarkerPosition(result.longitude, result.latitude);
              setAddress(result.address);
              setSearchResults([]);
            }}>
              {result.address}
            </Button>
          </div>
        ))}
      </div>

      {/* Bản đồ chọn tọa độ */}
      <div
        ref={mapContainerRef}
        style={{
          width: '100%',
          height: '420px',
          borderRadius: '8px',
          overflow: 'hidden',
          border: '1px solid #e2e8f0',
          position: 'relative',
        }}
      />

      {/* Thông tin vị trí đã chọn */}
      <Card
        size="small"
        style={{
          marginTop: 12,
          background: '#f8fafc',
          border: '1px solid #cbd5e1',
          borderRadius: 8,
        }}
        styles={{ body: { padding: '12px 16px' } }}
      >
        <Row gutter={[16, 8]} align="middle">
          <Col xs={24} md={16}>
            <Text type="secondary"><label htmlFor={addressId}>Địa chỉ điểm đã chọn</label></Text>
            <Input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Nhập hoặc chỉnh sửa chi tiết tên công trình, số nhà..."
              id={addressId}
            />
          </Col>
          <Col xs={24} md={9} style={{ textAlign: 'right' }}>
            <Space size={6} wrap>
              <Tag color="blue">Vĩ độ: {coords.lat.toFixed(5)}</Tag>
              <Tag color="cyan">Kinh độ: {coords.lng.toFixed(5)}</Tag>
            </Space>
          </Col>
        </Row>
      </Card>
    </Modal>
  );
};
