import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { AccessGrant, Principal } from './access';
import { LoginDto } from './login.dto';
import { Prisma } from '@prisma/client';
export declare class AuthService {
    private readonly prisma;
    private readonly jwt;
    private readonly settings;
    private readonly dummyHash;
    constructor(prisma: PrismaService, jwt: JwtService, config: ConfigService);
    login(dto: LoginDto, ip: string): Promise<{
        accessToken: string;
        expiresAt: string;
        user: {
            id: string;
            username: string;
            fullName: string;
            role: import(".prisma/client").$Enums.Role | undefined;
            branchId: string | null | undefined;
            locationId: string | null | undefined;
            phone: string | null | undefined;
            email: string | null | undefined;
            grants: AccessGrant[];
            branches: {
                id: string;
                name: string;
                code: string;
            }[];
            companyScope: boolean;
            permissions: string[];
        };
    }>;
    private limitLogin;
    private loadGrants;
    authenticatePayload(payload: unknown, db?: Prisma.TransactionClient): Promise<Principal>;
    refreshSession(user: Principal): Promise<{
        accessToken: string;
        expiresAt: string;
        user: {
            id: string;
            username: string;
            fullName: string;
            role: import(".prisma/client").$Enums.Role | undefined;
            branchId: string | null | undefined;
            locationId: string | null | undefined;
            phone: string | null | undefined;
            email: string | null | undefined;
            grants: AccessGrant[];
            branches: {
                id: string;
                name: string;
                code: string;
            }[];
            companyScope: boolean;
            permissions: string[];
        };
    }>;
    authenticateToken(token: string, db?: Prisma.TransactionClient): Promise<Principal>;
    profile(user: Principal): Promise<{
        id: string;
        username: string;
        fullName: string;
        role: import(".prisma/client").$Enums.Role | undefined;
        branchId: string | null | undefined;
        locationId: string | null | undefined;
        phone: string | null | undefined;
        email: string | null | undefined;
        grants: AccessGrant[];
        branches: {
            id: string;
            name: string;
            code: string;
        }[];
        companyScope: boolean;
        permissions: string[];
    }>;
    principalForWorker(userId: string): Promise<Principal>;
    logout(user: Principal): Promise<{
        loggedOut: boolean;
    }>;
}
