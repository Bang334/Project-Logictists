"use strict";
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length, r = c < 3 ? target : desc === null ? desc = Object.getOwnPropertyDescriptor(target, key) : desc, d;
    if (typeof Reflect === "object" && typeof Reflect.decorate === "function") r = Reflect.decorate(decorators, target, key, desc);
    else for (var i = decorators.length - 1; i >= 0; i--) if (d = decorators[i]) r = (c < 3 ? d(r) : c > 3 ? d(target, key, r) : d(target, key)) || r;
    return c > 3 && r && Object.defineProperty(target, key, r), r;
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.BigIntSerializationInterceptor = void 0;
const common_1 = require("@nestjs/common");
const rxjs_1 = require("rxjs");
const serializeBigInts = (value) => {
    if (typeof value === 'bigint') {
        return value.toString();
    }
    if (Array.isArray(value)) {
        return value.map(serializeBigInts);
    }
    if (value === null || typeof value !== 'object') {
        return value;
    }
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) {
        return value;
    }
    return Object.fromEntries(Object.entries(value).map(([key, nestedValue]) => [
        key,
        serializeBigInts(nestedValue),
    ]));
};
let BigIntSerializationInterceptor = class BigIntSerializationInterceptor {
    intercept(_context, next) {
        return next.handle().pipe((0, rxjs_1.map)(serializeBigInts));
    }
};
exports.BigIntSerializationInterceptor = BigIntSerializationInterceptor;
exports.BigIntSerializationInterceptor = BigIntSerializationInterceptor = __decorate([
    (0, common_1.Injectable)()
], BigIntSerializationInterceptor);
//# sourceMappingURL=bigint-serialization.interceptor.js.map