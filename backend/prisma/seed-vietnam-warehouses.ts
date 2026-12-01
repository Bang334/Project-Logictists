import { PrismaClient, WarehouseRole } from '@prisma/client';

const prisma = new PrismaClient();

export interface VietnamWarehouseSeed {
  code: string;
  name: string;
  address: string;
  latitude: number;
  longitude: number;
  provinceCode: string;
  provinceName: string;
  branchCode: 'BRANCH-HAN' | 'BRANCH-DAD' | 'BRANCH-NTR' | 'BRANCH-SGN';
  warehouseRole: WarehouseRole;
  dockingTimeSec: number;
  handlingSecPerTon: number;
  handlingSecPerPackage: number;
  maxVehiclePayloadKg: number;
  maxVehicleLengthCm: number;
  hasForklift: boolean;
  operatingWindows: Array<{ start_sec: number; end_sec: number }>;
}

const HUB_WINDOWS = [{ start_sec: 5 * 3600, end_sec: 22 * 3600 }];
const STD_WINDOWS = [{ start_sec: 6 * 3600, end_sec: 20 * 3600 }];
const DAY_WINDOWS = [{ start_sec: 7 * 3600, end_sec: 18 * 3600 }];

export const VIETNAM_WAREHOUSES: VietnamWarehouseSeed[] = [
  // ==================== MIỀN BẮC (BRANCH-HAN) ====================
  // Hà Nội (7 kho)
  { code: 'WH-HN-01', name: 'Kho Chi Nhánh Hà Nội - Long Biên', address: 'KCN Sài Đồng B, Long Biên, Hà Nội', latitude: 21.0345, longitude: 105.9082, provinceCode: 'HN', provinceName: 'Hà Nội', branchCode: 'BRANCH-HAN', warehouseRole: 'HUB', dockingTimeSec: 900, handlingSecPerTon: 180, handlingSecPerPackage: 15, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-HN-02', name: 'Kho KCN Quang Minh - Mê Linh, Hà Nội', address: 'KCN Quang Minh, Mê Linh, Hà Nội', latitude: 21.1965, longitude: 105.7812, provinceCode: 'HN', provinceName: 'Hà Nội', branchCode: 'BRANCH-HAN', warehouseRole: 'HUB', dockingTimeSec: 900, handlingSecPerTon: 180, handlingSecPerPackage: 15, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-HN-03', name: 'Kho KCN Bắc Thăng Long - Đông Anh, Hà Nội', address: 'KCN Bắc Thăng Long, Đông Anh, Hà Nội', latitude: 21.1275, longitude: 105.7745, provinceCode: 'HN', provinceName: 'Hà Nội', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-HN-04', name: 'Kho Trung chuyển Thường Tín - Hà Nội', address: 'Cụm CN Quất Động, Thường Tín, Hà Nội', latitude: 20.8425, longitude: 105.8712, provinceCode: 'HN', provinceName: 'Hà Nội', branchCode: 'BRANCH-HAN', warehouseRole: 'TRANSIT', dockingTimeSec: 600, handlingSecPerTon: 220, handlingSecPerPackage: 20, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-HN-05', name: 'Kho Logistics Gia Lâm - Hà Nội', address: 'KCN Phú Thị, Gia Lâm, Hà Nội', latitude: 21.0185, longitude: 105.9742, provinceCode: 'HN', provinceName: 'Hà Nội', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-HN-06', name: 'Kho Phân phối Nam Từ Liêm - Hà Nội', address: 'Đường Lê Quang Đạo, Nam Từ Liêm, Hà Nội', latitude: 21.0124, longitude: 105.7642, provinceCode: 'HN', provinceName: 'Hà Nội', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 240, handlingSecPerPackage: 20, maxVehiclePayloadKg: 5000, maxVehicleLengthCm: 750, hasForklift: false, operatingWindows: DAY_WINDOWS },
  { code: 'WH-HN-07', name: 'Kho CNC Hòa Lạc - Thạch Thất, Hà Nội', address: 'Khu CNC Hòa Lạc, Thạch Thất, Hà Nội', latitude: 20.9965, longitude: 105.5315, provinceCode: 'HN', provinceName: 'Hà Nội', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Hải Phòng (4 kho)
  { code: 'WH-HPH-01', name: 'Kho Cảng Đình Vũ - Hải Phòng', address: 'KCN Đình Vũ, Hải An, Hải Phòng', latitude: 20.8449, longitude: 106.7235, provinceCode: 'HP', provinceName: 'Hải Phòng', branchCode: 'BRANCH-HAN', warehouseRole: 'HUB', dockingTimeSec: 900, handlingSecPerTon: 180, handlingSecPerPackage: 15, maxVehiclePayloadKg: 30000, maxVehicleLengthCm: 1650, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-HPH-02', name: 'Kho VSIP Thủy Nguyên - Hải Phòng', address: 'KCN VSIP, Thủy Nguyên, Hải Phòng', latitude: 20.9035, longitude: 106.6642, provinceCode: 'HP', provinceName: 'Hải Phòng', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-HPH-03', name: 'Kho KCN Tràng Duệ - An Dương, Hải Phòng', address: 'KCN Tràng Duệ, An Dương, Hải Phòng', latitude: 20.8245, longitude: 106.5642, provinceCode: 'HP', provinceName: 'Hải Phòng', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-HPH-04', name: 'Kho Cảng Lạch Huyện - Cát Hải, Hải Phòng', address: 'Đảo Cát Hải, Cát Hải, Hải Phòng', latitude: 20.8185, longitude: 106.8752, provinceCode: 'HP', provinceName: 'Hải Phòng', branchCode: 'BRANCH-HAN', warehouseRole: 'TRANSIT', dockingTimeSec: 900, handlingSecPerTon: 180, handlingSecPerPackage: 15, maxVehiclePayloadKg: 30000, maxVehicleLengthCm: 1650, hasForklift: true, operatingWindows: HUB_WINDOWS },
  // Bắc Ninh (3 kho)
  { code: 'WH-BNH-01', name: 'Kho KCN Yên Phong - Bắc Ninh', address: 'KCN Yên Phong, Yên Phong, Bắc Ninh', latitude: 21.1781, longitude: 106.0710, provinceCode: 'BN', provinceName: 'Bắc Ninh', branchCode: 'BRANCH-HAN', warehouseRole: 'HUB', dockingTimeSec: 720, handlingSecPerTon: 180, handlingSecPerPackage: 15, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-BNH-02', name: 'Kho KCN Quế Võ - Bắc Ninh', address: 'KCN Quế Võ, TP. Bắc Ninh, Bắc Ninh', latitude: 21.1585, longitude: 106.1342, provinceCode: 'BN', provinceName: 'Bắc Ninh', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BNH-03', name: 'Kho KCN Tiên Sơn - Từ Sơn, Bắc Ninh', address: 'KCN Tiên Sơn, Từ Sơn, Bắc Ninh', latitude: 21.1145, longitude: 106.0085, provinceCode: 'BN', provinceName: 'Bắc Ninh', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Bắc Giang (2 kho)
  { code: 'WH-BGI-01', name: 'Kho KCN Quang Châu - Việt Yên, Bắc Giang', address: 'KCN Quang Châu, Việt Yên, Bắc Giang', latitude: 21.2365, longitude: 106.1324, provinceCode: 'BG', provinceName: 'Bắc Giang', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BGI-02', name: 'Kho KCN Song Khê - TP. Bắc Giang', address: 'KCN Song Khê - Nội Hoàng, TP. Bắc Giang', latitude: 21.2642, longitude: 106.1785, provinceCode: 'BG', provinceName: 'Bắc Giang', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Hưng Yên (2 kho)
  { code: 'WH-HYN-01', name: 'Kho KCN Phố Nối A - Văn Lâm, Hưng Yên', address: 'KCN Phố Nối A, Văn Lâm, Hưng Yên', latitude: 20.9462, longitude: 106.0485, provinceCode: 'HY', provinceName: 'Hưng Yên', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-HYN-02', name: 'Kho KCN Thăng Long II - Yên Mỹ, Hưng Yên', address: 'KCN Thăng Long II, Yên Mỹ, Hưng Yên', latitude: 20.8965, longitude: 106.0542, provinceCode: 'HY', provinceName: 'Hưng Yên', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Hải Dương (2 kho)
  { code: 'WH-HDU-01', name: 'Kho KCN Đại An - TP. Hải Dương', address: 'KCN Đại An, TP. Hải Dương, Hải Dương', latitude: 20.9425, longitude: 106.2712, provinceCode: 'HD', provinceName: 'Hải Dương', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-HDU-02', name: 'Kho KCN Phúc Điền - Cẩm Giàng, Hải Dương', address: 'KCN Phúc Điền, Cẩm Giàng, Hải Dương', latitude: 20.9405, longitude: 106.2085, provinceCode: 'HD', provinceName: 'Hải Dương', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Quảng Ninh (2 kho)
  { code: 'WH-QNI-01', name: 'Kho Cảng Cái Lân - Hạ Long, Quảng Ninh', address: 'KCN Cái Lân, Bãi Cháy, Hạ Long, Quảng Ninh', latitude: 20.9685, longitude: 107.0185, provinceCode: 'QN', provinceName: 'Quảng Ninh', branchCode: 'BRANCH-HAN', warehouseRole: 'HUB', dockingTimeSec: 720, handlingSecPerTon: 190, handlingSecPerPackage: 16, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-QNI-02', name: 'Kho Cửa khẩu Móng Cái - Quảng Ninh', address: 'KCN Hải Yên, TP. Móng Cái, Quảng Ninh', latitude: 21.5225, longitude: 107.9462, provinceCode: 'QN', provinceName: 'Quảng Ninh', branchCode: 'BRANCH-HAN', warehouseRole: 'TRANSIT', dockingTimeSec: 720, handlingSecPerTon: 220, handlingSecPerPackage: 20, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Vĩnh Phúc (2 kho)
  { code: 'WH-VPH-01', name: 'Kho KCN Khai Quang - Vĩnh Yên, Vĩnh Phúc', address: 'KCN Khai Quang, TP. Vĩnh Yên, Vĩnh Phúc', latitude: 21.3012, longitude: 105.6125, provinceCode: 'VP', provinceName: 'Vĩnh Phúc', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-VPH-02', name: 'Kho KCN Bá Thiện II - Bình Xuyên, Vĩnh Phúc', address: 'KCN Bá Thiện II, Bình Xuyên, Vĩnh Phúc', latitude: 21.2985, longitude: 105.6785, provinceCode: 'VP', provinceName: 'Vĩnh Phúc', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Thái Nguyên (2 kho)
  { code: 'WH-TNG-01', name: 'Kho KCN Yên Bình - Phổ Yên, Thái Nguyên', address: 'KCN Yên Bình, TP. Phổ Yên, Thái Nguyên', latitude: 21.4255, longitude: 105.8752, provinceCode: 'TN', provinceName: 'Thái Nguyên', branchCode: 'BRANCH-HAN', warehouseRole: 'HUB', dockingTimeSec: 720, handlingSecPerTon: 180, handlingSecPerPackage: 15, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-TNG-02', name: 'Kho KCN Sông Công I - Thái Nguyên', address: 'KCN Sông Công I, TP. Sông Công, Thái Nguyên', latitude: 21.4842, longitude: 105.8425, provinceCode: 'TN', provinceName: 'Thái Nguyên', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Các tỉnh miền Bắc khác (1 kho/tỉnh)
  { code: 'WH-NBH-01', name: 'Kho KCN Gián Khẩu - Ninh Bình', address: 'KCN Gián Khẩu, Gia Viễn, Ninh Bình', latitude: 20.2581, longitude: 105.9745, provinceCode: 'NB', provinceName: 'Ninh Bình', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-HNA-01', name: 'Kho KCN Đồng Văn II - Duy Tiên, Hà Nam', address: 'KCN Đồng Văn II, Duy Tiên, Hà Nam', latitude: 20.6425, longitude: 105.9212, provinceCode: 'HM', provinceName: 'Hà Nam', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-NDH-01', name: 'Kho KCN Hòa Xá - TP. Nam Định', address: 'KCN Hòa Xá, TP. Nam Định, Nam Định', latitude: 20.4312, longitude: 106.1425, provinceCode: 'ND', provinceName: 'Nam Định', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 20, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-TBH-01', name: 'Kho KCN Nguyễn Đức Cảnh - Thái Bình', address: 'KCN Nguyễn Đức Cảnh, TP. Thái Bình', latitude: 20.4512, longitude: 106.3225, provinceCode: 'TB', provinceName: 'Thái Bình', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 20, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-PTH-01', name: 'Kho KCN Thụy Vân - Việt Trì, Phú Thọ', address: 'KCN Thụy Vân, TP. Việt Trì, Phú Thọ', latitude: 21.3485, longitude: 105.3512, provinceCode: 'PT', provinceName: 'Phú Thọ', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-LSO-01', name: 'Kho Trung chuyển Đồng Đăng - Lạng Sơn', address: 'Khu kinh tế cửa khẩu Đồng Đăng, Cao Lộc, Lạng Sơn', latitude: 21.9465, longitude: 106.6985, provinceCode: 'LS', provinceName: 'Lạng Sơn', branchCode: 'BRANCH-HAN', warehouseRole: 'TRANSIT', dockingTimeSec: 720, handlingSecPerTon: 220, handlingSecPerPackage: 20, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-LCA-01', name: 'Kho KCN Bắc Duyên Hải - TP. Lào Cai', address: 'KCN Bắc Duyên Hải, TP. Lào Cai', latitude: 22.4912, longitude: 103.9685, provinceCode: 'LC', provinceName: 'Lào Cai', branchCode: 'BRANCH-HAN', warehouseRole: 'TRANSIT', dockingTimeSec: 600, handlingSecPerTon: 230, handlingSecPerPackage: 20, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: DAY_WINDOWS },
  { code: 'WH-HBI-01', name: 'Kho KCN Lương Sơn - Hòa Bình', address: 'KCN Lương Sơn, Lương Sơn, Hòa Bình', latitude: 20.8752, longitude: 105.5125, provinceCode: 'HB', provinceName: 'Hòa Bình', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 230, handlingSecPerPackage: 20, maxVehiclePayloadKg: 12000, maxVehicleLengthCm: 1000, hasForklift: false, operatingWindows: DAY_WINDOWS },
  { code: 'WH-SLA-01', name: 'Kho Trung tâm TP. Sơn La', address: 'Chiềng Sinh, TP. Sơn La, Sơn La', latitude: 21.3085, longitude: 103.9365, provinceCode: 'SL', provinceName: 'Sơn La', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 240, handlingSecPerPackage: 22, maxVehiclePayloadKg: 10000, maxVehicleLengthCm: 900, hasForklift: false, operatingWindows: DAY_WINDOWS },
  { code: 'WH-DBI-01', name: 'Kho Logistics TP. Điện Biên Phủ', address: 'Noong Bua, TP. Điện Biên Phủ, Điện Biên', latitude: 21.3912, longitude: 103.0215, provinceCode: 'DB', provinceName: 'Điện Biên', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 250, handlingSecPerPackage: 22, maxVehiclePayloadKg: 10000, maxVehicleLengthCm: 900, hasForklift: false, operatingWindows: DAY_WINDOWS },
  { code: 'WH-LCH-01', name: 'Kho Trung chuyển TP. Lai Châu', address: 'Đoàn Kết, TP. Lai Châu, Lai Châu', latitude: 22.3912, longitude: 103.4585, provinceCode: 'LI', provinceName: 'Lai Châu', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 250, handlingSecPerPackage: 22, maxVehiclePayloadKg: 8000, maxVehicleLengthCm: 850, hasForklift: false, operatingWindows: DAY_WINDOWS },
  { code: 'WH-YBA-01', name: 'Kho KCN Phía Nam - TP. Yên Bái', address: 'KCN Phía Nam, Văn Phú, TP. Yên Bái', latitude: 21.6825, longitude: 104.9185, provinceCode: 'YB', provinceName: 'Yên Bái', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 230, handlingSecPerPackage: 20, maxVehiclePayloadKg: 12000, maxVehicleLengthCm: 1000, hasForklift: false, operatingWindows: DAY_WINDOWS },
  { code: 'WH-TQU-01', name: 'Kho KCN Long Bình An - Tuyên Quang', address: 'KCN Long Bình An, TP. Tuyên Quang', latitude: 21.7485, longitude: 105.2285, provinceCode: 'TQ', provinceName: 'Tuyên Quang', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 230, handlingSecPerPackage: 20, maxVehiclePayloadKg: 12000, maxVehicleLengthCm: 1000, hasForklift: false, operatingWindows: DAY_WINDOWS },
  { code: 'WH-HGI-01', name: 'Kho Trung chuyển Phương Thiện - Hà Giang', address: 'Phương Thiện, TP. Hà Giang', latitude: 22.7925, longitude: 104.9812, provinceCode: 'HG', provinceName: 'Hà Giang', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 250, handlingSecPerPackage: 22, maxVehiclePayloadKg: 8000, maxVehicleLengthCm: 850, hasForklift: false, operatingWindows: DAY_WINDOWS },
  { code: 'WH-CBA-01', name: 'Kho Trung chuyển Đề Thám - Cao Bằng', address: 'Đề Thám, TP. Cao Bằng', latitude: 22.6585, longitude: 106.2512, provinceCode: 'CB', provinceName: 'Cao Bằng', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 250, handlingSecPerPackage: 22, maxVehiclePayloadKg: 8000, maxVehicleLengthCm: 850, hasForklift: false, operatingWindows: DAY_WINDOWS },
  { code: 'WH-BKA-01', name: 'Kho KCN Thanh Bình - Chợ Mới, Bắc Kạn', address: 'KCN Thanh Bình, Chợ Mới, Bắc Kạn', latitude: 21.8842, longitude: 105.7825, provinceCode: 'BK', provinceName: 'Bắc Kạn', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 240, handlingSecPerPackage: 22, maxVehiclePayloadKg: 10000, maxVehicleLengthCm: 900, hasForklift: false, operatingWindows: DAY_WINDOWS },
  // Thanh Hóa - Nghệ An - Hà Tĩnh (thuộc miền Bắc/Bắc Trung Bộ - BRANCH-HAN)
  { code: 'WH-THA-01', name: 'Kho KCN Lễ Môn - TP. Thanh Hóa', address: 'KCN Lễ Môn, TP. Thanh Hóa, Thanh Hóa', latitude: 19.7975, longitude: 105.8152, provinceCode: 'TH', provinceName: 'Thanh Hóa', branchCode: 'BRANCH-HAN', warehouseRole: 'HUB', dockingTimeSec: 720, handlingSecPerTon: 190, handlingSecPerPackage: 16, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-THA-02', name: 'Kho KKT Nghi Sơn - Thanh Hóa', address: 'KKT Nghi Sơn, TX. Nghi Sơn, Thanh Hóa', latitude: 19.3425, longitude: 105.7852, provinceCode: 'TH', provinceName: 'Thanh Hóa', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-NAN-01', name: 'Kho KCN VSIP Nghệ An - TP. Vinh', address: 'KCN VSIP, Hưng Nguyên, Nghệ An', latitude: 18.6982, longitude: 105.6231, provinceCode: 'NA', provinceName: 'Nghệ An', branchCode: 'BRANCH-HAN', warehouseRole: 'HUB', dockingTimeSec: 720, handlingSecPerTon: 190, handlingSecPerPackage: 16, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-NAN-02', name: 'Kho KCN Hoàng Mai I - Nghệ An', address: 'KCN Hoàng Mai I, TX. Hoàng Mai, Nghệ An', latitude: 19.2452, longitude: 105.7025, provinceCode: 'NA', provinceName: 'Nghệ An', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-HTH-01', name: 'Kho Trung chuyển Thạch Hà - Hà Tĩnh', address: 'Thạch Long, Thạch Hà, Hà Tĩnh', latitude: 18.3428, longitude: 105.9057, provinceCode: 'HT', provinceName: 'Hà Tĩnh', branchCode: 'BRANCH-HAN', warehouseRole: 'TRANSIT', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },

  // ==================== MIỀN TRUNG (BRANCH-DAD) ====================
  // Đà Nẵng (4 kho)
  { code: 'WH-DAD-01', name: 'Kho Chi Nhánh Đà Nẵng - Hòa Cầm', address: 'KCN Hòa Cầm, Cẩm Lệ, Đà Nẵng', latitude: 16.0125, longitude: 108.1874, provinceCode: 'DD', provinceName: 'Đà Nẵng', branchCode: 'BRANCH-DAD', warehouseRole: 'HUB', dockingTimeSec: 900, handlingSecPerTon: 180, handlingSecPerPackage: 15, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-DAD-02', name: 'Kho KCN Hòa Khánh - Liên Chiểu, Đà Nẵng', address: 'KCN Hòa Khánh, Liên Chiểu, Đà Nẵng', latitude: 16.0715, longitude: 108.1412, provinceCode: 'DD', provinceName: 'Đà Nẵng', branchCode: 'BRANCH-DAD', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-DAD-03', name: 'Kho Cảng Tiên Sa - Sơn Trà, Đà Nẵng', address: 'Cảng Tiên Sa, Thọ Quang, Sơn Trà, Đà Nẵng', latitude: 16.1185, longitude: 108.2235, provinceCode: 'DD', provinceName: 'Đà Nẵng', branchCode: 'BRANCH-DAD', warehouseRole: 'TRANSIT', dockingTimeSec: 720, handlingSecPerTon: 190, handlingSecPerPackage: 16, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-DAD-04', name: 'Kho KCN Liên Chiểu - Đà Nẵng', address: 'KCN Liên Chiểu, Hòa Hiệp Bắc, Đà Nẵng', latitude: 16.1285, longitude: 108.1225, provinceCode: 'DD', provinceName: 'Đà Nẵng', branchCode: 'BRANCH-DAD', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Quảng Bình, Quảng Trị, Huế
  { code: 'WH-QBI-01', name: 'Kho KCN Tây Bắc Đồng Hới - Quảng Bình', address: 'KCN Tây Bắc Đồng Hới, TP. Đồng Hới, Quảng Bình', latitude: 17.4825, longitude: 106.5925, provinceCode: 'QB', provinceName: 'Quảng Bình', branchCode: 'BRANCH-DAD', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-QTR-01', name: 'Kho KCN Nam Đông Hà - Quảng Trị', address: 'KCN Nam Đông Hà, TP. Đông Hà, Quảng Trị', latitude: 16.7985, longitude: 107.1105, provinceCode: 'QT', provinceName: 'Quảng Trị', branchCode: 'BRANCH-DAD', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-HUE-01', name: 'Kho KCN Phú Bài - Thừa Thiên Huế', address: 'KCN Phú Bài, TX. Hương Thủy, Thừa Thiên Huế', latitude: 16.4021, longitude: 107.6845, provinceCode: 'TT', provinceName: 'Thừa Thiên Huế', branchCode: 'BRANCH-DAD', warehouseRole: 'HUB', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Quảng Nam, Quảng Ngãi, Bình Định (2 kho/tỉnh)
  { code: 'WH-QNA-01', name: 'Kho KCN Chu Lai - Núi Thành, Quảng Nam', address: 'KKT mở Chu Lai, Núi Thành, Quảng Nam', latitude: 15.4358, longitude: 108.6652, provinceCode: 'QM', provinceName: 'Quảng Nam', branchCode: 'BRANCH-DAD', warehouseRole: 'HUB', dockingTimeSec: 720, handlingSecPerTon: 190, handlingSecPerPackage: 16, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-QNA-02', name: 'Kho KCN Điện Nam - Điện Bàn, Quảng Nam', address: 'KCN Điện Nam - Điện Ngọc, Điện Bàn, Quảng Nam', latitude: 15.9325, longitude: 108.2345, provinceCode: 'QM', provinceName: 'Quảng Nam', branchCode: 'BRANCH-DAD', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-QNG-01', name: 'Kho KKT Dung Quất - Quảng Ngãi', address: 'KKT Dung Quất, Bình Sơn, Quảng Ngãi', latitude: 15.3352, longitude: 108.7745, provinceCode: 'QG', provinceName: 'Quảng Ngãi', branchCode: 'BRANCH-DAD', warehouseRole: 'HUB', dockingTimeSec: 720, handlingSecPerTon: 190, handlingSecPerPackage: 16, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-QNG-02', name: 'Kho KCN VSIP Quảng Ngãi - Sơn Tịnh', address: 'KCN VSIP, Tịnh Phong, Sơn Tịnh, Quảng Ngãi', latitude: 15.1745, longitude: 108.8125, provinceCode: 'QG', provinceName: 'Quảng Ngãi', branchCode: 'BRANCH-DAD', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BDI-01', name: 'Kho KCN Phú Tài - Quy Nhơn, Bình Định', address: 'KCN Phú Tài, TP. Quy Nhơn, Bình Định', latitude: 13.7654, longitude: 109.1682, provinceCode: 'BI', provinceName: 'Bình Định', branchCode: 'BRANCH-DAD', warehouseRole: 'HUB', dockingTimeSec: 720, handlingSecPerTon: 190, handlingSecPerPackage: 16, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-BDI-02', name: 'Kho KCN Nhơn Hội - Quy Nhơn, Bình Định', address: 'KKT Nhơn Hội, TP. Quy Nhơn, Bình Định', latitude: 13.8412, longitude: 109.2652, provinceCode: 'BI', provinceName: 'Bình Định', branchCode: 'BRANCH-DAD', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Tây Nguyên phía Bắc (Kon Tum, Gia Lai)
  { code: 'WH-KTU-01', name: 'Kho KCN Hòa Bình - TP. Kon Tum', address: 'KCN Hòa Bình, TP. Kon Tum, Kon Tum', latitude: 14.3312, longitude: 107.9825, provinceCode: 'KT', provinceName: 'Kon Tum', branchCode: 'BRANCH-DAD', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 230, handlingSecPerPackage: 20, maxVehiclePayloadKg: 12000, maxVehicleLengthCm: 1000, hasForklift: false, operatingWindows: DAY_WINDOWS },
  { code: 'WH-GLA-01', name: 'Kho KCN Trà Đa - Pleiku, Gia Lai', address: 'KCN Trà Đa, TP. Pleiku, Gia Lai', latitude: 13.9985, longitude: 108.0542, provinceCode: 'GL', provinceName: 'Gia Lai', branchCode: 'BRANCH-DAD', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-GLA-02', name: 'Kho Trung chuyển An Khê - Gia Lai', address: 'Phường An Tân, TX. An Khê, Gia Lai', latitude: 13.9525, longitude: 108.6512, provinceCode: 'GL', provinceName: 'Gia Lai', branchCode: 'BRANCH-DAD', warehouseRole: 'TRANSIT', dockingTimeSec: 450, handlingSecPerTon: 220, handlingSecPerPackage: 20, maxVehiclePayloadKg: 12000, maxVehicleLengthCm: 1000, hasForklift: false, operatingWindows: DAY_WINDOWS },

  // ==================== NAM TRUNG BỘ & TÂY NGUYÊN NAM (BRANCH-NTR) ====================
  // Khánh Hòa (3 kho)
  { code: 'WH-NTR-01', name: 'Kho Chi Nhánh Nha Trang - Khánh Hòa', address: 'KCN Suối Dầu, Cam Lâm, Khánh Hòa', latitude: 12.2485, longitude: 109.1834, provinceCode: 'KH', provinceName: 'Khánh Hòa', branchCode: 'BRANCH-NTR', warehouseRole: 'HUB', dockingTimeSec: 900, handlingSecPerTon: 180, handlingSecPerPackage: 15, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-NTR-02', name: 'Kho Cảng Cam Ranh - Khánh Hòa', address: 'Ba Ngòi, TP. Cam Ranh, Khánh Hòa', latitude: 11.8842, longitude: 109.1485, provinceCode: 'KH', provinceName: 'Khánh Hòa', branchCode: 'BRANCH-NTR', warehouseRole: 'TRANSIT', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-NTR-03', name: 'Kho KKT Vân Phong - Ninh Hòa, Khánh Hòa', address: 'Ninh Thủy, TX. Ninh Hòa, Khánh Hòa', latitude: 12.5625, longitude: 109.2185, provinceCode: 'KH', provinceName: 'Khánh Hòa', branchCode: 'BRANCH-NTR', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Phú Yên, Ninh Thuận, Bình Thuận, Đắk Lắk, Đắk Nông, Lâm Đồng
  { code: 'WH-PYE-01', name: 'Kho KCN Hòa Hiệp - Tuy Hòa, Phú Yên', address: 'KCN Hòa Hiệp, Đông Hòa, Phú Yên', latitude: 13.0254, longitude: 109.3212, provinceCode: 'PY', provinceName: 'Phú Yên', branchCode: 'BRANCH-NTR', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-NTH-01', name: 'Kho KCN Thành Hải - Phan Rang, Ninh Thuận', address: 'KCN Thành Hải, TP. Phan Rang - Tháp Chàm, Ninh Thuận', latitude: 11.5885, longitude: 108.9952, provinceCode: 'NT', provinceName: 'Ninh Thuận', branchCode: 'BRANCH-NTR', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BTH-01', name: 'Kho KCN Phan Thiết - Bình Thuận', address: 'KCN Phan Thiết, TP. Phan Thiết, Bình Thuận', latitude: 10.9452, longitude: 108.1052, provinceCode: 'BT', provinceName: 'Bình Thuận', branchCode: 'BRANCH-NTR', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BTH-02', name: 'Kho KCN Hàm Kiệm - Hàm Thuận Nam, Bình Thuận', address: 'KCN Hàm Kiệm, Hàm Thuận Nam, Bình Thuận', latitude: 10.8742, longitude: 107.9812, provinceCode: 'BT', provinceName: 'Bình Thuận', branchCode: 'BRANCH-NTR', warehouseRole: 'TRANSIT', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-DLA-01', name: 'Kho KCN Hòa Phú - Buôn Ma Thuột, Đắk Lắk', address: 'KCN Hòa Phú, TP. Buôn Ma Thuột, Đắk Lắk', latitude: 12.5785, longitude: 107.9685, provinceCode: 'DL', provinceName: 'Đắk Lắk', branchCode: 'BRANCH-NTR', warehouseRole: 'HUB', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-DLA-02', name: 'Kho Logistics Tân An - Buôn Ma Thuột, Đắk Lắk', address: 'Cụm CN Tân An, TP. Buôn Ma Thuột, Đắk Lắk', latitude: 12.6952, longitude: 108.0812, provinceCode: 'DL', provinceName: 'Đắk Lắk', branchCode: 'BRANCH-NTR', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-DNO-01', name: 'Kho KCN Tâm Thắng - Cư Jút, Đắk Nông', address: 'KCN Tâm Thắng, Cư Jút, Đắk Nông', latitude: 12.5812, longitude: 107.9052, provinceCode: 'DO', provinceName: 'Đắk Nông', branchCode: 'BRANCH-NTR', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 230, handlingSecPerPackage: 20, maxVehiclePayloadKg: 12000, maxVehicleLengthCm: 1000, hasForklift: false, operatingWindows: DAY_WINDOWS },
  { code: 'WH-LDG-01', name: 'Kho Logistics Đức Trọng - Lâm Đồng', address: 'KCN Phú Hội, Đức Trọng, Lâm Đồng', latitude: 11.7412, longitude: 108.3745, provinceCode: 'LD', provinceName: 'Lâm Đồng', branchCode: 'BRANCH-NTR', warehouseRole: 'HUB', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-LDG-02', name: 'Kho KCN Lộc Sơn - Bảo Lộc, Lâm Đồng', address: 'KCN Lộc Sơn, TP. Bảo Lộc, Lâm Đồng', latitude: 11.5285, longitude: 107.8225, provinceCode: 'LD', provinceName: 'Lâm Đồng', branchCode: 'BRANCH-NTR', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 220, handlingSecPerPackage: 20, maxVehiclePayloadKg: 12000, maxVehicleLengthCm: 1000, hasForklift: true, operatingWindows: DAY_WINDOWS },

  // ==================== MIỀN NAM (BRANCH-SGN) ====================
  // TP. Hồ Chí Minh (8 kho)
  { code: 'WH-SGN-01', name: 'Kho Chi Nhánh Sóng Thần - TP. Thủ Đức, HCM', address: 'KCN Sóng Thần 1, TP. Dĩ An / Thủ Đức, TP.HCM', latitude: 10.8924, longitude: 106.7582, provinceCode: 'SG', provinceName: 'TP. Hồ Chí Minh', branchCode: 'BRANCH-SGN', warehouseRole: 'HUB', dockingTimeSec: 900, handlingSecPerTon: 160, handlingSecPerPackage: 12, maxVehiclePayloadKg: 30000, maxVehicleLengthCm: 1650, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-SGN-02', name: 'Kho Cảng Cát Lái - TP. Thủ Đức, HCM', address: 'Cảng Cát Lái, Cát Lái, TP. Thủ Đức, TP.HCM', latitude: 10.7615, longitude: 106.7945, provinceCode: 'SG', provinceName: 'TP. Hồ Chí Minh', branchCode: 'BRANCH-SGN', warehouseRole: 'HUB', dockingTimeSec: 900, handlingSecPerTon: 160, handlingSecPerPackage: 14, maxVehiclePayloadKg: 30000, maxVehicleLengthCm: 1650, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-SGN-03', name: 'Kho KCN Tân Bình - Tân Phú, TP.HCM', address: 'KCN Tân Bình, Tây Thạnh, Tân Phú, TP.HCM', latitude: 10.8142, longitude: 106.6185, provinceCode: 'SG', provinceName: 'TP. Hồ Chí Minh', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 16, maxVehiclePayloadKg: 10000, maxVehicleLengthCm: 900, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-SGN-04', name: 'Kho KCN Tân Tạo - Bình Tân, TP.HCM', address: 'KCN Tân Tạo, Tân Tạo A, Bình Tân, TP.HCM', latitude: 10.7425, longitude: 106.5825, provinceCode: 'SG', provinceName: 'TP. Hồ Chí Minh', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 190, handlingSecPerPackage: 15, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-SGN-05', name: 'Kho KCN Hiệp Phước - Nhà Bè, TP.HCM', address: 'KCN Hiệp Phước, Hiệp Phước, Nhà Bè, TP.HCM', latitude: 10.6385, longitude: 106.7485, provinceCode: 'SG', provinceName: 'TP. Hồ Chí Minh', branchCode: 'BRANCH-SGN', warehouseRole: 'HUB', dockingTimeSec: 720, handlingSecPerTon: 180, handlingSecPerPackage: 15, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-SGN-06', name: 'Kho KCN Tây Bắc Củ Chi - TP.HCM', address: 'KCN Tây Bắc Củ Chi, Tân An Hội, Củ Chi, TP.HCM', latitude: 10.9712, longitude: 106.4725, provinceCode: 'SG', provinceName: 'TP. Hồ Chí Minh', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-SGN-07', name: 'Kho Trung chuyển Bình Chánh - TP.HCM', address: 'KCN Lê Minh Xuân, Bình Chánh, TP.HCM', latitude: 10.7285, longitude: 106.5125, provinceCode: 'SG', provinceName: 'TP. Hồ Chí Minh', branchCode: 'BRANCH-SGN', warehouseRole: 'TRANSIT', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-SGN-08', name: 'Kho KCX Tân Thuận - Quận 7, TP.HCM', address: 'KCX Tân Thuận, Tân Thuận Đông, Quận 7, TP.HCM', latitude: 10.7525, longitude: 106.7385, provinceCode: 'SG', provinceName: 'TP. Hồ Chí Minh', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 12000, maxVehicleLengthCm: 1000, hasForklift: true, operatingWindows: DAY_WINDOWS },
  // Bình Dương (5 kho)
  { code: 'WH-BDU-01', name: 'Kho VSIP I - Thuận An, Bình Dương', address: 'KCN VSIP I, Thuận Giao, Thuận An, Bình Dương', latitude: 10.9355, longitude: 106.7185, provinceCode: 'BD', provinceName: 'Bình Dương', branchCode: 'BRANCH-SGN', warehouseRole: 'HUB', dockingTimeSec: 720, handlingSecPerTon: 180, handlingSecPerPackage: 15, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-BDU-02', name: 'Kho VSIP II - Tân Uyên, Bình Dương', address: 'KCN VSIP II, Vĩnh Tân, Tân Uyên, Bình Dương', latitude: 11.1025, longitude: 106.7012, provinceCode: 'BD', provinceName: 'Bình Dương', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 190, handlingSecPerPackage: 16, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BDU-03', name: 'Kho KCN Mỹ Phước 3 - Bến Cát, Bình Dương', address: 'KCN Mỹ Phước 3, Thới Hòa, Bến Cát, Bình Dương', latitude: 11.1185, longitude: 106.6142, provinceCode: 'BD', provinceName: 'Bình Dương', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BDU-04', name: 'Kho KCN Tân Đông Hiệp B - Dĩ An, Bình Dương', address: 'KCN Tân Đông Hiệp B, TP. Dĩ An, Bình Dương', latitude: 10.9165, longitude: 106.7685, provinceCode: 'BD', provinceName: 'Bình Dương', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 16, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BDU-05', name: 'Kho KCN Bàu Bàng - Bình Dương', address: 'KCN Bàu Bàng, Lai Uyên, Bàu Bàng, Bình Dương', latitude: 11.2485, longitude: 106.6252, provinceCode: 'BD', provinceName: 'Bình Dương', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Đồng Nai (5 kho)
  { code: 'WH-DNI-01', name: 'Kho KCN Amata - Biên Hòa, Đồng Nai', address: 'KCN Amata, Long Bình, TP. Biên Hòa, Đồng Nai', latitude: 10.9425, longitude: 106.8925, provinceCode: 'DN', provinceName: 'Đồng Nai', branchCode: 'BRANCH-SGN', warehouseRole: 'HUB', dockingTimeSec: 720, handlingSecPerTon: 180, handlingSecPerPackage: 15, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-DNI-02', name: 'Kho KCN Long Thành - Đồng Nai', address: 'KCN Long Thành, Tam An, Long Thành, Đồng Nai', latitude: 10.8085, longitude: 106.9585, provinceCode: 'DN', provinceName: 'Đồng Nai', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 190, handlingSecPerPackage: 16, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-DNI-03', name: 'Kho KCN Nhơn Trạch 2 - Đồng Nai', address: 'KCN Nhơn Trạch 2, Phú Hội, Nhơn Trạch, Đồng Nai', latitude: 10.7285, longitude: 106.9125, provinceCode: 'DN', provinceName: 'Đồng Nai', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-DNI-04', name: 'Kho KCN Bàu Xéo - Trảng Bom, Đồng Nai', address: 'KCN Bàu Xéo, Đồi 61, Trảng Bom, Đồng Nai', latitude: 10.9485, longitude: 107.0325, provinceCode: 'DN', provinceName: 'Đồng Nai', branchCode: 'BRANCH-SGN', warehouseRole: 'TRANSIT', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-DNI-05', name: 'Kho KCN Long Khánh - Đồng Nai', address: 'KCN Long Khánh, Bình Lộc, TP. Long Khánh, Đồng Nai', latitude: 10.9452, longitude: 107.2285, provinceCode: 'DN', provinceName: 'Đồng Nai', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Bà Rịa - Vũng Tàu (3 kho)
  { code: 'WH-BRV-01', name: 'Kho Cảng Cái Mép - Phú Mỹ, BR-VT', address: 'KCN Cái Mép, Tân Phước, TX. Phú Mỹ, BR-VT', latitude: 10.5625, longitude: 107.0425, provinceCode: 'BV', provinceName: 'Bà Rịa - Vũng Tàu', branchCode: 'BRANCH-SGN', warehouseRole: 'HUB', dockingTimeSec: 900, handlingSecPerTon: 170, handlingSecPerPackage: 15, maxVehiclePayloadKg: 30000, maxVehicleLengthCm: 1650, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-BRV-02', name: 'Kho KCN Châu Đức - Bà Rịa - Vũng Tàu', address: 'KCN Sonadezi Châu Đức, Nghĩa Thành, Châu Đức, BR-VT', latitude: 10.6185, longitude: 107.2245, provinceCode: 'BV', provinceName: 'Bà Rịa - Vũng Tàu', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BRV-03', name: 'Kho KCN Đông Xuyên - TP. Vũng Tàu', address: 'KCN Đông Xuyên, Rạch Dừa, TP. Vũng Tàu, BR-VT', latitude: 10.3912, longitude: 107.1185, provinceCode: 'BV', provinceName: 'Bà Rịa - Vũng Tàu', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Long An (3 kho)
  { code: 'WH-LAN-01', name: 'Kho KCN Thuận Đạo - Bến Lức, Long An', address: 'KCN Thuận Đạo, Thị trấn Bến Lức, Long An', latitude: 10.6352, longitude: 106.5052, provinceCode: 'LA', provinceName: 'Long An', branchCode: 'BRANCH-SGN', warehouseRole: 'HUB', dockingTimeSec: 720, handlingSecPerTon: 180, handlingSecPerPackage: 15, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-LAN-02', name: 'Kho KCN Tân Đức - Đức Hòa, Long An', address: 'KCN Tân Đức, Đức Hòa Hạ, Đức Hòa, Long An', latitude: 10.7885, longitude: 106.4625, provinceCode: 'LA', provinceName: 'Long An', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-LAN-03', name: 'Kho KCN Long Hậu - Cần Giuộc, Long An', address: 'KCN Long Hậu, Cần Giuộc, Long An', latitude: 10.6185, longitude: 106.7125, provinceCode: 'LA', provinceName: 'Long An', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 190, handlingSecPerPackage: 16, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Cần Thơ (3 kho)
  { code: 'WH-CTO-01', name: 'Kho Logistics Cái Răng - TP. Cần Thơ', address: 'KCN Hưng Phú 1, Cái Răng, TP. Cần Thơ', latitude: 10.0155, longitude: 105.7685, provinceCode: 'CT', provinceName: 'Cần Thơ', branchCode: 'BRANCH-SGN', warehouseRole: 'HUB', dockingTimeSec: 720, handlingSecPerTon: 180, handlingSecPerPackage: 15, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-CTO-02', name: 'Kho KCN Trà Nóc - Bình Thủy, Cần Thơ', address: 'KCN Trà Nóc 1, Bình Thủy, TP. Cần Thơ', latitude: 10.0942, longitude: 105.7025, provinceCode: 'CT', provinceName: 'Cần Thơ', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-CTO-03', name: 'Kho KCN Thốt Nốt - Cần Thơ', address: 'KCN Thốt Nốt, Thốt Nốt, TP. Cần Thơ', latitude: 10.2425, longitude: 105.5525, provinceCode: 'CT', provinceName: 'Cần Thơ', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Tây Ninh, Bình Phước (2 kho/tỉnh)
  { code: 'WH-TNI-01', name: 'Kho KCN Trảng Bàng - Tây Ninh', address: 'KCN Trảng Bàng, An Tịnh, TX. Trảng Bàng, Tây Ninh', latitude: 11.0185, longitude: 106.3825, provinceCode: 'TY', provinceName: 'Tây Ninh', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-TNI-02', name: 'Kho KCN Phước Đông - Gò Dầu, Tây Ninh', address: 'KCN Phước Đông, Gò Dầu, Tây Ninh', latitude: 11.1485, longitude: 106.2825, provinceCode: 'TY', provinceName: 'Tây Ninh', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BPH-01', name: 'Kho KCN Chơn Thành I - Bình Phước', address: 'KCN Chơn Thành I, TX. Chơn Thành, Bình Phước', latitude: 11.4285, longitude: 106.6125, provinceCode: 'BP', provinceName: 'Bình Phước', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BPH-02', name: 'Kho KCN Đồng Xoài I - Bình Phước', address: 'KCN Đồng Xoài I, TP. Đồng Xoài, Bình Phước', latitude: 11.5312, longitude: 106.8725, provinceCode: 'BP', provinceName: 'Bình Phước', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  // Đồng bằng sông Cửu Long (1-2 kho/tỉnh)
  { code: 'WH-TGI-01', name: 'Kho KCN Tân Hương - Châu Thành, Tiền Giang', address: 'KCN Tân Hương, Châu Thành, Tiền Giang', latitude: 10.4612, longitude: 106.3525, provinceCode: 'TG', provinceName: 'Tiền Giang', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-TGI-02', name: 'Kho KCN Mỹ Tho - Tiền Giang', address: 'KCN Mỹ Tho, Trung An, TP. Mỹ Tho, Tiền Giang', latitude: 10.3712, longitude: 106.3225, provinceCode: 'TG', provinceName: 'Tiền Giang', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-VLG-01', name: 'Kho Trung chuyển Hòa Phú - Vĩnh Long', address: 'KCN Hòa Phú, Long Hồ, Vĩnh Long', latitude: 10.2535, longitude: 105.9722, provinceCode: 'VL', provinceName: 'Vĩnh Long', branchCode: 'BRANCH-SGN', warehouseRole: 'TRANSIT', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-DTH-01', name: 'Kho KCN Sa Đéc - Đồng Tháp', address: 'KCN Sa Đéc, TP. Sa Đéc, Đồng Tháp', latitude: 10.3085, longitude: 105.7385, provinceCode: 'DT', provinceName: 'Đồng Tháp', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-DTH-02', name: 'Kho KCN Trần Quốc Toản - Cao Lãnh, Đồng Tháp', address: 'KCN Trần Quốc Toản, TP. Cao Lãnh, Đồng Tháp', latitude: 10.4485, longitude: 105.6125, provinceCode: 'DT', provinceName: 'Đồng Tháp', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 220, handlingSecPerPackage: 20, maxVehiclePayloadKg: 12000, maxVehicleLengthCm: 1000, hasForklift: true, operatingWindows: DAY_WINDOWS },
  { code: 'WH-AGI-01', name: 'Kho KCN Bình Hòa - Châu Thành, An Giang', address: 'KCN Bình Hòa, Châu Thành, An Giang', latitude: 10.4485, longitude: 105.3325, provinceCode: 'AG', provinceName: 'An Giang', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-AGI-02', name: 'Kho Logistics Mỹ Thới - Long Xuyên, An Giang', address: 'Cảng Mỹ Thới, TP. Long Xuyên, An Giang', latitude: 10.3425, longitude: 105.4785, provinceCode: 'AG', provinceName: 'An Giang', branchCode: 'BRANCH-SGN', warehouseRole: 'TRANSIT', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-KGI-01', name: 'Kho KCN Thạnh Lộc - Châu Thành, Kiên Giang', address: 'KCN Thạnh Lộc, Châu Thành, Kiên Giang', latitude: 9.9385, longitude: 105.1385, provinceCode: 'KG', provinceName: 'Kiên Giang', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BTR-01', name: 'Kho KCN Giao Long - Châu Thành, Bến Tre', address: 'KCN Giao Long, Châu Thành, Bến Tre', latitude: 10.2812, longitude: 106.4285, provinceCode: 'BR', provinceName: 'Bến Tre', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 220, handlingSecPerPackage: 20, maxVehiclePayloadKg: 12000, maxVehicleLengthCm: 1000, hasForklift: true, operatingWindows: DAY_WINDOWS },
  { code: 'WH-TVI-01', name: 'Kho KCN Long Đức - TP. Trà Vinh', address: 'KCN Long Đức, TP. Trà Vinh, Trà Vinh', latitude: 9.9685, longitude: 106.3425, provinceCode: 'TV', provinceName: 'Trà Vinh', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 220, handlingSecPerPackage: 20, maxVehiclePayloadKg: 12000, maxVehicleLengthCm: 1000, hasForklift: true, operatingWindows: DAY_WINDOWS },
  { code: 'WH-HGI-02', name: 'Kho KCN Tân Phú Thạnh - Hậu Giang', address: 'KCN Tân Phú Thạnh, Châu Thành A, Hậu Giang', latitude: 9.9585, longitude: 105.7385, provinceCode: 'HG2', provinceName: 'Hậu Giang', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-STR-01', name: 'Kho KCN An Nghiệp - TP. Sóc Trăng', address: 'KCN An Nghiệp, Châu Thành, Sóc Trăng', latitude: 9.6385, longitude: 105.9512, provinceCode: 'ST', provinceName: 'Sóc Trăng', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 220, handlingSecPerPackage: 20, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: DAY_WINDOWS },
  { code: 'WH-BLI-01', name: 'Kho KCN Trà Kha - TP. Bạc Liêu', address: 'KCN Trà Kha, Phường 8, TP. Bạc Liêu', latitude: 9.2985, longitude: 105.7025, provinceCode: 'BL', provinceName: 'Bạc Liêu', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 230, handlingSecPerPackage: 20, maxVehiclePayloadKg: 12000, maxVehicleLengthCm: 1000, hasForklift: false, operatingWindows: DAY_WINDOWS },
  { code: 'WH-CMA-01', name: 'Kho KCN Khánh An - U Minh, Cà Mau', address: 'KCN Khánh An, U Minh, Cà Mau', latitude: 9.2285, longitude: 105.1185, provinceCode: 'CM', provinceName: 'Cà Mau', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 230, handlingSecPerPackage: 20, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: DAY_WINDOWS },
];

// Bổ sung thêm kho phụ ở các tỉnh/TP công nghiệp lớn để tổng >105 kho
export const EXTRA_DENSITY_WAREHOUSES: VietnamWarehouseSeed[] = [
  { code: 'WH-HN-08', name: 'Kho KCN Phú Nghĩa - Chương Mỹ, Hà Nội', address: 'KCN Phú Nghĩa, Chương Mỹ, Hà Nội', latitude: 20.9225, longitude: 105.6625, provinceCode: 'HN', provinceName: 'Hà Nội', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-HN-09', name: 'Kho KCN Nội Bài - Sóc Sơn, Hà Nội', address: 'KCN Nội Bài, Quang Tiến, Sóc Sơn, Hà Nội', latitude: 21.2245, longitude: 105.8185, provinceCode: 'HN', provinceName: 'Hà Nội', branchCode: 'BRANCH-HAN', warehouseRole: 'TRANSIT', dockingTimeSec: 600, handlingSecPerTon: 190, handlingSecPerPackage: 16, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: HUB_WINDOWS },
  { code: 'WH-SGN-09', name: 'Kho KCN Đông Nam - Củ Chi, TP.HCM', address: 'KCN Đông Nam, Hòa Phú, Củ Chi, TP.HCM', latitude: 10.9852, longitude: 106.6085, provinceCode: 'SG', provinceName: 'TP. Hồ Chí Minh', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 190, handlingSecPerPackage: 16, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-SGN-10', name: 'Kho KCN Vĩnh Lộc - Bình Chánh, TP.HCM', address: 'KCN Vĩnh Lộc, Vĩnh Lộc A, Bình Chánh, TP.HCM', latitude: 10.8225, longitude: 106.5885, provinceCode: 'SG', provinceName: 'TP. Hồ Chí Minh', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 16, maxVehiclePayloadKg: 15000, maxVehicleLengthCm: 1100, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BDU-06', name: 'Kho KCN Nam Tân Uyên - Bình Dương', address: 'KCN Nam Tân Uyên, Khánh Bình, Tân Uyên, Bình Dương', latitude: 11.0312, longitude: 106.7685, provinceCode: 'BD', provinceName: 'Bình Dương', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 190, handlingSecPerPackage: 16, maxVehiclePayloadKg: 25000, maxVehicleLengthCm: 1400, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BDU-07', name: 'Kho KCN Rạch Bắp - Bến Cát, Bình Dương', address: 'KCN Rạch Bắp, An Điền, Bến Cát, Bình Dương', latitude: 11.1485, longitude: 106.5285, provinceCode: 'BD', provinceName: 'Bình Dương', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-DNI-06', name: 'Kho KCN Giang Điền - Trảng Bom, Đồng Nai', address: 'KCN Giang Điền, Giang Điền, Trảng Bom, Đồng Nai', latitude: 10.9025, longitude: 107.0185, provinceCode: 'DN', provinceName: 'Đồng Nai', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-DNI-07', name: 'Kho KCN Hố Nai - Trảng Bom, Đồng Nai', address: 'KCN Hố Nai, Hố Nai 3, Trảng Bom, Đồng Nai', latitude: 10.9585, longitude: 106.9525, provinceCode: 'DN', provinceName: 'Đồng Nai', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-HPH-05', name: 'Kho KCN Nam Cầu Kiền - Thủy Nguyên, Hải Phòng', address: 'KCN Nam Cầu Kiền, Kiền Bái, Thủy Nguyên, Hải Phòng', latitude: 20.9225, longitude: 106.6085, provinceCode: 'HP', provinceName: 'Hải Phòng', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-BNH-04', name: 'Kho KCN Đại Đồng - Hoàn Sơn, Bắc Ninh', address: 'KCN Đại Đồng - Hoàn Sơn, Tiên Du, Bắc Ninh', latitude: 21.1025, longitude: 105.9825, provinceCode: 'BN', provinceName: 'Bắc Ninh', branchCode: 'BRANCH-HAN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 20000, maxVehicleLengthCm: 1300, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-DAD-05', name: 'Kho KCN Hòa Ninh - Hòa Vang, Đà Nẵng', address: 'Hòa Ninh, Hòa Vang, TP. Đà Nẵng', latitude: 16.0585, longitude: 108.0785, provinceCode: 'DD', provinceName: 'Đà Nẵng', branchCode: 'BRANCH-DAD', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 210, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-LAN-04', name: 'Kho KCN Cầu Tràm - Cần Đước, Long An', address: 'KCN Cầu Tràm, Long Trạch, Cần Đước, Long An', latitude: 10.6025, longitude: 106.5925, provinceCode: 'LA', provinceName: 'Long An', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 600, handlingSecPerTon: 200, handlingSecPerPackage: 18, maxVehiclePayloadKg: 18000, maxVehicleLengthCm: 1200, hasForklift: true, operatingWindows: STD_WINDOWS },
  { code: 'WH-CTO-04', name: 'Kho KCN Thới Lai - Cần Thơ', address: 'Thị trấn Thới Lai, Thới Lai, TP. Cần Thơ', latitude: 10.0625, longitude: 105.5625, provinceCode: 'CT', provinceName: 'Cần Thơ', branchCode: 'BRANCH-SGN', warehouseRole: 'WAREHOUSE', dockingTimeSec: 450, handlingSecPerTon: 220, handlingSecPerPackage: 20, maxVehiclePayloadKg: 12000, maxVehicleLengthCm: 1000, hasForklift: true, operatingWindows: DAY_WINDOWS },
];

export const ALL_VIETNAM_WAREHOUSES = [...VIETNAM_WAREHOUSES, ...EXTRA_DENSITY_WAREHOUSES];

export const MAJOR_TOLL_CORRIDORS: Array<{
  fromProvinceCode: string;
  toProvinceCode: string;
  highwayName: string;
  baseTollVnd: number;
  distanceHintKm: number;
}> = [
  { fromProvinceCode: 'HN', toProvinceCode: 'HP', highwayName: 'Cao tốc Hà Nội - Hải Phòng (CT04)', baseTollVnd: 210000, distanceHintKm: 105 },
  { fromProvinceCode: 'HN', toProvinceCode: 'QN', highwayName: 'Cao tốc HN - HP - Hạ Long - Vân Đồn', baseTollVnd: 320000, distanceHintKm: 175 },
  { fromProvinceCode: 'HN', toProvinceCode: 'NB', highwayName: 'Cao tốc Pháp Vân - Cầu Giẽ - Ninh Bình', baseTollVnd: 115000, distanceHintKm: 90 },
  { fromProvinceCode: 'HN', toProvinceCode: 'TH', highwayName: 'Cao tốc Bắc Nam (Mai Sơn - QL45)', baseTollVnd: 195000, distanceHintKm: 155 },
  { fromProvinceCode: 'HN', toProvinceCode: 'NA', highwayName: 'Cao tốc Bắc Nam (Hà Nội - Diễn Châu)', baseTollVnd: 360000, distanceHintKm: 290 },
  { fromProvinceCode: 'HN', toProvinceCode: 'LC', highwayName: 'Cao tốc Nội Bài - Lào Cai (CT05)', baseTollVnd: 300000, distanceHintKm: 245 },
  { fromProvinceCode: 'HN', toProvinceCode: 'TN', highwayName: 'Cao tốc Hà Nội - Thái Nguyên (CT07)', baseTollVnd: 75000, distanceHintKm: 70 },
  { fromProvinceCode: 'HN', toProvinceCode: 'BN', highwayName: 'QL1A Hà Nội - Bắc Ninh', baseTollVnd: 35000, distanceHintKm: 35 },
  { fromProvinceCode: 'HN', toProvinceCode: 'DD', highwayName: 'Trục Bắc Nam (Hà Nội - Đà Nẵng)', baseTollVnd: 920000, distanceHintKm: 765 },
  { fromProvinceCode: 'HN', toProvinceCode: 'SG', highwayName: 'Trục xuyên Việt (Hà Nội - TP.HCM)', baseTollVnd: 2150000, distanceHintKm: 1700 },
  { fromProvinceCode: 'DD', toProvinceCode: 'TT', highwayName: 'Hầm Hải Vân - La Sơn - Túy Loan', baseTollVnd: 110000, distanceHintKm: 95 },
  { fromProvinceCode: 'DD', toProvinceCode: 'QM', highwayName: 'Cao tốc Đà Nẵng - Quảng Ngãi (CT01)', baseTollVnd: 95000, distanceHintKm: 65 },
  { fromProvinceCode: 'DD', toProvinceCode: 'QG', highwayName: 'Cao tốc Đà Nẵng - Quảng Ngãi', baseTollVnd: 195000, distanceHintKm: 135 },
  { fromProvinceCode: 'DD', toProvinceCode: 'BI', highwayName: 'QL1A / Cao tốc Đà Nẵng - Quy Nhơn', baseTollVnd: 340000, distanceHintKm: 310 },
  { fromProvinceCode: 'DD', toProvinceCode: 'KH', highwayName: 'Trục Miền Trung (Đà Nẵng - Nha Trang)', baseTollVnd: 580000, distanceHintKm: 530 },
  { fromProvinceCode: 'DD', toProvinceCode: 'SG', highwayName: 'Trục Miền Trung - Nam (Đà Nẵng - TP.HCM)', baseTollVnd: 1180000, distanceHintKm: 930 },
  { fromProvinceCode: 'SG', toProvinceCode: 'DN', highwayName: 'Cao tốc TP.HCM - Long Thành - Dầu Giây', baseTollVnd: 98000, distanceHintKm: 55 },
  { fromProvinceCode: 'SG', toProvinceCode: 'BD', highwayName: 'BOT Quốc lộ 13 / Mỹ Phước - Tân Vạn', baseTollVnd: 35000, distanceHintKm: 30 },
  { fromProvinceCode: 'SG', toProvinceCode: 'BV', highwayName: 'Cao tốc HCMC - Long Thành - QL51', baseTollVnd: 120000, distanceHintKm: 85 },
  { fromProvinceCode: 'SG', toProvinceCode: 'LA', highwayName: 'Cao tốc TP.HCM - Trung Lương (Bến Lức)', baseTollVnd: 45000, distanceHintKm: 35 },
  { fromProvinceCode: 'SG', toProvinceCode: 'TG', highwayName: 'Cao tốc TP.HCM - Trung Lương', baseTollVnd: 85000, distanceHintKm: 70 },
  { fromProvinceCode: 'SG', toProvinceCode: 'CT', highwayName: 'Cao tốc TP.HCM - Trung Lương - Mỹ Thuận - Cần Thơ', baseTollVnd: 220000, distanceHintKm: 165 },
  { fromProvinceCode: 'SG', toProvinceCode: 'BT', highwayName: 'Cao tốc Dầu Giây - Phan Thiết', baseTollVnd: 195000, distanceHintKm: 165 },
  { fromProvinceCode: 'SG', toProvinceCode: 'KH', highwayName: 'Cao tốc Bắc Nam (TP.HCM - Nha Trang)', baseTollVnd: 480000, distanceHintKm: 410 },
  { fromProvinceCode: 'SG', toProvinceCode: 'LD', highwayName: 'Cao tốc Long Thành - Dầu Giây - QL20 (Đức Trọng)', baseTollVnd: 210000, distanceHintKm: 280 },
  { fromProvinceCode: 'KH', toProvinceCode: 'LD', highwayName: 'Đèo Khánh Lê - QL27C (Nha Trang - Đà Lạt)', baseTollVnd: 45000, distanceHintKm: 135 },
];

export async function seedVietnamWarehousesAndPolicies() {
  const branches = await prisma.branch.findMany({
    where: { active: true },
    select: { id: true, code: true },
  });
  const branchIdByCode = new Map(branches.map((b) => [b.code, b.id]));

  for (const wh of ALL_VIETNAM_WAREHOUSES) {
    const managingBranchId = branchIdByCode.get(wh.branchCode);
    if (!managingBranchId) continue;

    await prisma.location.upsert({
      where: { code: wh.code },
      update: {
        name: wh.name,
        type: 'CENTRAL_WAREHOUSE',
        managingBranchId,
        address: wh.address,
        latitude: wh.latitude,
        longitude: wh.longitude,
        provinceCode: wh.provinceCode,
        provinceName: wh.provinceName,
        warehouseRole: wh.warehouseRole,
        dockingTimeSec: wh.dockingTimeSec,
        handlingSecPerTon: wh.handlingSecPerTon,
        handlingSecPerPackage: wh.handlingSecPerPackage,
        maxVehiclePayloadKg: wh.maxVehiclePayloadKg,
        maxVehicleLengthCm: wh.maxVehicleLengthCm,
        hasForklift: wh.hasForklift,
        operatingWindows: wh.operatingWindows,
        active: true,
      },
      create: {
        code: wh.code,
        name: wh.name,
        type: 'CENTRAL_WAREHOUSE',
        managingBranchId,
        address: wh.address,
        latitude: wh.latitude,
        longitude: wh.longitude,
        provinceCode: wh.provinceCode,
        provinceName: wh.provinceName,
        warehouseRole: wh.warehouseRole,
        dockingTimeSec: wh.dockingTimeSec,
        handlingSecPerTon: wh.handlingSecPerTon,
        handlingSecPerPackage: wh.handlingSecPerPackage,
        maxVehiclePayloadKg: wh.maxVehiclePayloadKg,
        maxVehicleLengthCm: wh.maxVehicleLengthCm,
        hasForklift: wh.hasForklift,
        operatingWindows: wh.operatingWindows,
        totalHoldingSlots: 200,
        availableHoldingSlots: 200,
        active: true,
      },
    });
  }

  // Enrich depot locations (DEMO-DEPOT-BRANCH-*, STRESS-*) with province metadata so toll/constraints work
  const depotProvinceMeta: Record<string, { provinceCode: string; provinceName: string }> = {
    'DEMO-DEPOT-BRANCH-HAN': { provinceCode: 'HN', provinceName: 'Hà Nội' },
    'DEMO-DEPOT-BRANCH-DAD': { provinceCode: 'DD', provinceName: 'Đà Nẵng' },
    'DEMO-DEPOT-BRANCH-SGN': { provinceCode: 'SG', provinceName: 'TP. Hồ Chí Minh' },
    'STRESS-DAD-20261118-DEPOT': { provinceCode: 'DD', provinceName: 'Đà Nẵng' },
  };
  for (const [code, meta] of Object.entries(depotProvinceMeta)) {
    await prisma.location.updateMany({
      where: { code },
      data: {
        provinceCode: meta.provinceCode,
        provinceName: meta.provinceName,
        warehouseRole: 'HUB',
        dockingTimeSec: 600,
        hasForklift: true,
        operatingWindows: HUB_WINDOWS,
      },
    });
  }

  for (const tc of MAJOR_TOLL_CORRIDORS) {
    await prisma.tollCorridor.upsert({
      where: {
        fromProvinceCode_toProvinceCode: {
          fromProvinceCode: tc.fromProvinceCode,
          toProvinceCode: tc.toProvinceCode,
        },
      },
      update: {
        highwayName: tc.highwayName,
        baseTollVnd: tc.baseTollVnd,
        distanceHintKm: tc.distanceHintKm,
        active: true,
      },
      create: {
        fromProvinceCode: tc.fromProvinceCode,
        toProvinceCode: tc.toProvinceCode,
        highwayName: tc.highwayName,
        baseTollVnd: tc.baseTollVnd,
        distanceHintKm: tc.distanceHintKm,
        active: true,
      },
    });
  }

  await prisma.workPolicy.upsert({
    where: {
      code_revision: {
        code: 'VN_TTATGTDB_2024',
        revision: 1,
      },
    },
    update: {
      limits: {
        enabled: true,
        maxContinuousDrivingSec: 4 * 3600,
        shortRestDurationSec: 15 * 60,
        maxDailyDrivingSec: 10 * 3600,
        dailyRestDurationSec: 8 * 3600,
        maxWeeklyDrivingSec: 48 * 3600,
        minInterTripRestSec: 3600,
        overnightAllowanceVnd: 350000,
        restAllowanceDuringService: true,
      },
    },
    create: {
      code: 'VN_TTATGTDB_2024',
      revision: 1,
      effectiveFrom: new Date('2025-01-01T00:00:00Z'),
      jurisdiction: 'VN',
      approvalReference: 'Luật TTATGTĐB 2024 (36/2024/QH15)',
      limits: {
        enabled: true,
        maxContinuousDrivingSec: 4 * 3600,
        shortRestDurationSec: 15 * 60,
        maxDailyDrivingSec: 10 * 3600,
        dailyRestDurationSec: 8 * 3600,
        maxWeeklyDrivingSec: 48 * 3600,
        minInterTripRestSec: 3600,
        overnightAllowanceVnd: 350000,
        restAllowanceDuringService: true,
      },
    },
  });

  const totalWarehouses = await prisma.location.count({
    where: { type: 'CENTRAL_WAREHOUSE', active: true },
  });
  const totalTolls = await prisma.tollCorridor.count({ where: { active: true } });
  console.log(`Seeded warehouses=${totalWarehouses}, tollCorridors=${totalTolls}`);
}

if (require.main === module) {
  seedVietnamWarehousesAndPolicies()
    .catch((err) => {
      console.error(err);
      process.exit(1);
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
