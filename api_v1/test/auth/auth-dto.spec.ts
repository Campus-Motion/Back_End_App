import {
  ArgumentMetadata,
  BadRequestException,
  ValidationPipe,
} from '@nestjs/common';
import { RegisterDto } from '../../src/auth/dto/register.dto';
import { LoginDto } from '../../src/auth/dto/login.dto';
import { ChangePasswordDto } from '../../src/auth/dto/change-password.dto';

// Same options as the global pipe in main.ts.
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: true,
});

function validate(metatype: ArgumentMetadata['metatype'], value: unknown) {
  return pipe.transform(value, { type: 'body', metatype }) as Promise<unknown>;
}

// Resolves to the messages of the 400 the pipe throws for this body.
async function rejectionMessages(
  metatype: ArgumentMetadata['metatype'],
  body: unknown,
): Promise<string[]> {
  const error: unknown = await validate(metatype, body).catch(
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(BadRequestException);
  const response = (error as BadRequestException).getResponse() as {
    message: string[];
  };
  return response.message;
}

const validRegister = {
  username: 'flavien',
  email: 'flavien@epfl.ch',
  password: 'securepassword123',
};
const validLogin = { email: 'flavien@epfl.ch', password: 'x' };

// A syntactically valid email of exactly [length] characters (196 to 259):
// a 64-character local part and DNS labels of at most 63 characters.
function email(length: number): string {
  const lastLabel = 'd'.repeat(length - 196);
  return `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${lastLabel}.ch`;
}

describe('RegisterDto', () => {
  it('accepts a valid body unchanged', async () => {
    await expect(validate(RegisterDto, validRegister)).resolves.toEqual(
      validRegister,
    );
  });

  it.each([
    ['username', { ...validRegister, username: undefined }, 'username'],
    ['empty username', { ...validRegister, username: '' }, 'username'],
    ['email', { ...validRegister, email: undefined }, 'email'],
    ['invalid email', { ...validRegister, email: 'not-an-email' }, 'email'],
    ['password', { ...validRegister, password: undefined }, 'password'],
    ['7-char password', { ...validRegister, password: '1234567' }, 'password'],
  ])('rejects a missing or invalid %s', async (_case, body, field) => {
    const messages = await rejectionMessages(RegisterDto, body);
    expect(messages.some((m) => m.startsWith(field))).toBe(true);
  });

  it('accepts an 8-character password', async () => {
    await expect(
      validate(RegisterDto, { ...validRegister, password: '12345678' }),
    ).resolves.toBeDefined();
  });

  it.each([
    ['a 3-character username', { ...validRegister, username: 'abc' }],
    ['a 30-character username', { ...validRegister, username: 'a'.repeat(30) }],
    ['dots and underscores', { ...validRegister, username: 'jean.d_2' }],
    [
      'a 128-character password',
      { ...validRegister, password: 'p'.repeat(128) },
    ],
    ['a 254-character email', { ...validRegister, email: email(254) }],
  ])('accepts %s', async (_case, body) => {
    await expect(validate(RegisterDto, body)).resolves.toBeDefined();
  });

  it.each([
    ['2-char username', { ...validRegister, username: 'ab' }, 'username'],
    [
      '31-char username',
      { ...validRegister, username: 'a'.repeat(31) },
      'username',
    ],
    [
      'username with a space',
      { ...validRegister, username: 'jean d' },
      'username',
    ],
    [
      'username with a symbol',
      { ...validRegister, username: 'jean-d' },
      'username',
    ],
    [
      'username with an accent',
      { ...validRegister, username: 'josé' },
      'username',
    ],
    [
      '129-char password',
      { ...validRegister, password: 'p'.repeat(129) },
      'password',
    ],
    ['255-char email', { ...validRegister, email: email(255) }, 'email'],
  ])('rejects a %s', async (_case, body, field) => {
    const messages = await rejectionMessages(RegisterDto, body);
    expect(messages.some((m) => m.startsWith(field))).toBe(true);
  });
});

describe('LoginDto', () => {
  it('accepts a valid body unchanged', async () => {
    await expect(validate(LoginDto, validLogin)).resolves.toEqual(validLogin);
  });

  it.each([
    ['email', { password: 'x' }],
    ['password', { email: 'flavien@epfl.ch' }],
    ['email', { ...validLogin, email: '' }],
    ['password', { ...validLogin, password: 'p'.repeat(129) }],
    ['email', { ...validLogin, email: email(255) }],
  ])('rejects a missing, empty or oversized %s', async (field, body) => {
    const messages = await rejectionMessages(LoginDto, body);
    expect(messages.some((m) => m.startsWith(field))).toBe(true);
  });

  it('accepts a 128-character password', async () => {
    await expect(
      validate(LoginDto, { ...validLogin, password: 'p'.repeat(128) }),
    ).resolves.toBeDefined();
  });
});

describe('ChangePasswordDto', () => {
  const valid = { current_password: 'old', new_password: 'newPassword2' };

  it('accepts a short current password and a valid new one', async () => {
    await expect(validate(ChangePasswordDto, valid)).resolves.toEqual(valid);
  });

  it.each([
    ['current_password', { new_password: 'newPassword2' }],
    ['current_password', { ...valid, current_password: '' }],
    ['new_password', { current_password: 'old' }],
    ['new_password', { ...valid, new_password: '' }],
    ['new_password', { ...valid, new_password: '1234567' }],
    ['current_password', { ...valid, current_password: 'p'.repeat(129) }],
    ['new_password', { ...valid, new_password: 'p'.repeat(129) }],
  ])('rejects a missing, empty, short or oversized %s', async (field, body) => {
    const messages = await rejectionMessages(ChangePasswordDto, body);
    expect(messages.some((m) => m.startsWith(field))).toBe(true);
  });
});
