"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ConfiguredIoAdapter = void 0;
const platform_socket_io_1 = require("@nestjs/platform-socket.io");
class ConfiguredIoAdapter extends platform_socket_io_1.IoAdapter {
    constructor(app, allowedOrigins) {
        super(app);
        this.allowedOrigins = allowedOrigins;
    }
    createIOServer(port, options) {
        return super.createIOServer(port, {
            ...options,
            cors: {
                origin: this.allowedOrigins,
                credentials: true,
                methods: ['GET', 'POST'],
            },
        });
    }
}
exports.ConfiguredIoAdapter = ConfiguredIoAdapter;
//# sourceMappingURL=configured-io.adapter.js.map