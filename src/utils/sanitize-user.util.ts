export function sanitizeUser(user: any) {
    if (!user) return user;
    const obj = typeof user.toObject === "function" ? user.toObject() : { ...user };
    const { password, passwordHistory, mfaSecret, mfaTempSecret, mfaBackupCodes, ...safe } = obj;
    return safe;
}
