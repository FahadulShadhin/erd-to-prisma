import { describe, expect, it } from 'vitest'
import type { Edge, Node } from '@xyflow/react'
import type { Field } from '../types'
import { generateSqlAlchemyModels } from './generateSqlAlchemy'

function field(name: string, type: string, overrides: Partial<Field> = {}): Field {
  return {
    name,
    type,
    pk: false,
    fk: false,
    nullable: false,
    unique: false,
    ...overrides,
  }
}

function table(
  id: string,
  name: string,
  fields: Field[],
  extraData: Record<string, unknown> = {},
): Node {
  return {
    id,
    position: { x: 0, y: 0 },
    data: { name, fields, ...extraData },
  }
}

function relation(
  source: string,
  target: string,
  relationType: 'one-to-one' | 'one-to-many' | 'many-to-many' = 'one-to-many',
): Edge {
  return {
    id: `${source}-${target}`,
    source,
    target,
    data: { relationType },
  }
}

describe('generateSqlAlchemyModels', () => {
  it('generates SQLAlchemy 2.0 declarative models with enums, keys, and defaults', () => {
    const models = generateSqlAlchemyModels(
      [
        table('1', 'user', [
          field('id', 'Int_autoinc', { pk: true, nullable: false, unique: true }),
          field('email', 'String', { unique: true }),
          field('nickname', 'String', { nullable: true }),
          field('active', 'Boolean'),
          field('created_at', 'DateTime', { nullable: true }),
          field('updated at', 'DateTime', { nullable: true }),
          field('payload', 'Json', { nullable: true }),
          field('avatar', 'Bytes', { nullable: true }),
          field('role', 'Role'),
        ]),
      ],
      [],
      [
        { name: 'Role', values: ['USER', 'ADMIN'] },
        { name: 'Unused', values: ['A', 'B'] },
      ],
    )

    expect(models).toContain('from __future__ import annotations')
    expect(models).toContain('import enum')
    expect(models).toContain('from datetime import datetime')
    expect(models).toContain('from typing import Any, Optional')
    expect(models).toContain(`class Base(DeclarativeBase):
    pass`)
    expect(models).toContain(`def _enum_values(enum_cls: type[enum.Enum]) -> list[str]:
    return [member.value for member in enum_cls]`)
    expect(models).toContain(`class Role(str, enum.Enum):
    USER = "USER"
    ADMIN = "ADMIN"`)
    expect(models).not.toContain('class Unused')
    expect(models).toContain(`class User(Base):
    __tablename__ = "User"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    email: Mapped[str] = mapped_column(String, unique=True)
    nickname: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    active: Mapped[bool] = mapped_column(Boolean)
    created_at: Mapped[datetime] = mapped_column("createdAt", DateTime, server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column("updatedAt", DateTime, server_default=func.now(), onupdate=func.now())
    payload: Mapped[Optional[dict[str, Any]]] = mapped_column(JSON, nullable=True)
    avatar: Mapped[Optional[bytes]] = mapped_column(LargeBinary, nullable=True)
    role: Mapped[Role] = mapped_column(SAEnum(Role, name="Role", values_callable=_enum_values), default=Role.USER)`)
    expect(models.endsWith('\n')).toBe(true)
  })

  it('generates one-to-many relationships with a non-null indexed foreign key', () => {
    const models = generateSqlAlchemyModels(
      [
        table('1', 'user', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
        table('2', 'post', [
          field('id', 'Int_autoinc', { pk: true, nullable: false }),
          field('title', 'String'),
        ]),
      ],
      [relation('1', '2', 'one-to-many')],
    )

    expect(models).toContain(`class User(Base):
    __tablename__ = "User"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)

    posts: Mapped[list[Post]] = relationship(back_populates="user")`)
    expect(models).toContain(`class Post(Base):
    __tablename__ = "Post"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    title: Mapped[str] = mapped_column(String)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("User.id"), index=True)

    user: Mapped[User] = relationship(back_populates="posts")`)
    expect(models).toContain('ForeignKey')
  })

  it('reuses an existing foreign key field and aligns its type with the referenced primary key', () => {
    const models = generateSqlAlchemyModels(
      [
        table('1', 'user', [field('id', 'String_uuid', { pk: true, nullable: false })]),
        table('2', 'session', [
          field('id', 'Int_autoinc', { pk: true, nullable: false }),
          field('user_id', 'Int'),
        ]),
      ],
      [relation('1', '2', 'one-to-many')],
    )

    expect(models).toContain('id: Mapped[str] = mapped_column(String(36), primary_key=True, default=lambda: str(uuid.uuid4()))')
    expect(models).toContain('user_id: Mapped[str] = mapped_column(String(36), ForeignKey("User.id"))')
    expect(models.match(/user_id:/g)).toHaveLength(1)
    expect(models).toContain('import uuid')
  })

  it('generates one-to-one relationships with a unique foreign key', () => {
    const models = generateSqlAlchemyModels(
      [
        table('1', 'user', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
        table('2', 'profile', [
          field('id', 'Int_autoinc', { pk: true, nullable: false }),
          field('bio', 'String', { nullable: true }),
        ]),
      ],
      [relation('1', '2', 'one-to-one')],
    )

    expect(models).toContain(`class Profile(Base):
    __tablename__ = "Profile"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    bio: Mapped[Optional[str]] = mapped_column(String, nullable=True)
    user_id: Mapped[int] = mapped_column(Integer, ForeignKey("User.id"), unique=True)

    user: Mapped[User] = relationship(back_populates="profile", uselist=False)`)
    expect(models).toContain('profile: Mapped[Optional[Profile]] = relationship(back_populates="user", uselist=False)')
  })

  it('adds junction table constraints, indexes, and relationships', () => {
    const models = generateSqlAlchemyModels(
      [
        table('1', 'product', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
        table('2', 'category', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
        table(
          '3',
          'ProductCategory',
          [
            field('id', 'Int_autoinc', { pk: true, nullable: false }),
            field('product_id', 'Int', { fk: true }),
            field('category_id', 'Int', { fk: true }),
          ],
          { junctionTable: true },
        ),
      ],
      [relation('1', '3', 'one-to-many'), relation('2', '3', 'one-to-many')],
    )

    expect(models).toContain(`class ProductCategory(Base):
    __tablename__ = "ProductCategory"
    __table_args__ = (UniqueConstraint("product_id", "category_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    product_id: Mapped[int] = mapped_column(Integer, ForeignKey("Product.id"), index=True)
    category_id: Mapped[int] = mapped_column(Integer, ForeignKey("Category.id"), index=True)

    product: Mapped[Product] = relationship(back_populates="product_categories")
    category: Mapped[Category] = relationship(back_populates="product_categories")`)
    expect(models).toContain('product_categories: Mapped[list[ProductCategory]] = relationship(back_populates="product")')
    expect(models).toContain('product_categories: Mapped[list[ProductCategory]] = relationship(back_populates="category")')
  })

  it('creates an association table for direct many-to-many edges', () => {
    const models = generateSqlAlchemyModels(
      [
        table('1', 'post', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
        table('2', 'tag', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
      ],
      [relation('1', '2', 'many-to-many')],
    )

    expect(models).toContain(`post_tag = Table(
    "PostTag",
    Base.metadata,
    Column("post_id", Integer, ForeignKey("Post.id"), primary_key=True),
    Column("tag_id", Integer, ForeignKey("Tag.id"), primary_key=True),
)`)
    expect(models).toContain('tags: Mapped[list[Tag]] = relationship(back_populates="posts", secondary=post_tag)')
    expect(models).toContain('posts: Mapped[list[Post]] = relationship(back_populates="tags", secondary=post_tag)')
  })

  it('sanitizes Python identifiers, handles timestamp collisions, and avoids relation collisions', () => {
    const models = generateSqlAlchemyModels(
      [
        table('1', 'user_profile', [
          field('id', 'Int_autoinc', { pk: true, nullable: false }),
          field('createdAt', 'String'),
          field('created_at', 'DateTime'),
          field('Row 1', 'String', { nullable: true }),
          field('class', 'String'),
          field('metadata', 'String'),
          field('posts', 'String'),
        ]),
        table('2', 'post', [field('id', 'Int_autoinc', { pk: true, nullable: false })]),
      ],
      [relation('1', '2', 'one-to-many')],
    )

    expect(models).toContain('class UserProfile(Base):\n    __tablename__ = "User_profile"')
    expect(models).toContain('created_at: Mapped[str] = mapped_column("createdAt", String)')
    expect(models).toContain('created_at_2: Mapped[datetime] = mapped_column("created_at", DateTime, server_default=func.now())')
    expect(models).toContain('row_1: Mapped[Optional[str]] = mapped_column("Row 1", String, nullable=True)')
    expect(models).toContain('class_: Mapped[str] = mapped_column("class", String)')
    expect(models).toContain('metadata_: Mapped[str] = mapped_column("metadata", String)')
    expect(models).toContain('posts: Mapped[str] = mapped_column(String)')
    expect(models).toContain('posts_relation: Mapped[list[Post]] = relationship(back_populates="user_profile")')
    expect(models).toContain('user_profile_id: Mapped[int] = mapped_column(Integer, ForeignKey("User_profile.id"), index=True)')
    expect(models).toContain('user_profile: Mapped[UserProfile] = relationship(back_populates="posts_relation")')
  })

  it('sanitizes enum names and values and ignores unknown edges', () => {
    const models = generateSqlAlchemyModels(
      [
        table('1', 'order', [
          field('id', 'Int_autoinc', { pk: true, nullable: false }),
          field('status', 'order-status'),
        ]),
      ],
      [relation('1', 'missing', 'one-to-many')],
      [
        { name: 'order-status', values: ['in progress', '2fa', 'in_progress'] },
      ],
    )

    expect(models).toContain(`class OrderStatus(str, enum.Enum):
    IN_PROGRESS = "in progress"
    VALUE_2FA = "2fa"
    IN_PROGRESS_2 = "in_progress"`)
    expect(models).toContain('status: Mapped[OrderStatus] = mapped_column(SAEnum(OrderStatus, name="order-status", values_callable=_enum_values), default=OrderStatus.IN_PROGRESS)')
    expect(models).not.toContain('ForeignKey')
  })
})
