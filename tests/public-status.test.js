import { filterPublicCollections, isPubliclyPublished } from "../js/public-status.js";

const { describe, it } = window;
const { expect } = window.chai;

describe("Public draft visibility", () => {
    it("keeps published/approved records and legacy status-less records (visible !== false) visible, but hides drafts", () => {
        expect(isPubliclyPublished({ status: "published" })).to.equal(true);
        expect(isPubliclyPublished({ status: "PUBLISHED" })).to.equal(true);
        expect(isPubliclyPublished({ status: "approved" })).to.equal(true);
        expect(isPubliclyPublished({ status: "APPROVED" })).to.equal(true);
        expect(isPubliclyPublished({})).to.equal(true);
        expect(isPubliclyPublished({ visible: true })).to.equal(true);
        expect(isPubliclyPublished({ visible: false })).to.equal(false);
        expect(isPubliclyPublished({ status: "draft" })).to.equal(false);
        expect(isPubliclyPublished({ status: "review" })).to.equal(false);
    });

    it("hides draft books, their duplicate records, chapters, and explicit draft articles while keeping legacy status-less articles visible", () => {
        const { articles, books } = filterPublicCollections([
            { id: "draft-book", title: "Work in Progress", type: "BOOK", status: "draft" },
            { id: "duplicate-book", title: "Also Draft", type: "BOOK", status: "published", slug: "also-draft" },
            { id: "draft-chapter", title: "Hidden Chapter", bookId: "draft-book", status: "published" },
            { id: "legacy-chapter", title: "Hidden Legacy Chapter", bookSlug: "also-draft", isChapter: true },
            { id: "published-article", title: "Live Article", status: "published" },
            { id: "legacy-article", title: "Legacy Article" },
            { id: "draft-article", title: "Draft Article", status: "draft" }
        ], [
            { id: "draft-book", title: "Work in Progress", status: "published" },
            { id: "also-draft", title: "Also Draft", slug: "also-draft", status: "draft" },
            { id: "published-book", title: "Live Book", status: "published" }
        ]);

        expect(articles.map(article => article.id)).to.deep.equal(["published-article", "legacy-article"]);
        expect(books.map(book => book.id)).to.deep.equal(["published-book"]);
    });

    it("permanently excludes the stray untitled Nuqtha Press book while preserving real books", () => {
        const { books } = filterPublicCollections([], [
            {
                id: "B82Bw3OHhsMnWmEB8nPV",
                author: "Nuqtha Press",
                color: "#7b2d26",
                contents: [],
                order: 1,
                visible: true,
                status: "published",
                _imageCollection: "books"
            },
            {
                id: "stray-empty-title-book",
                title: "",
                author: "Nuqtha Press",
                contents: [],
                visible: true,
                status: "published",
                _imageCollection: "books"
            },
            {
                id: "dHZYGX0Ca7afRrmrbGzD",
                title: "ഖിലാഫതുർറാശിദ",
                author: "സുലൈമാൻ ഫൈസി കിഴിശ്ശേരി",
                slug: "khilaaphathurraashida",
                visible: true,
                status: "published",
                _imageCollection: "books"
            },
            {
                id: "2RfPIDoGeKrEjk14hRBL",
                title: "ഉമവിയ്യ ഖിലാഫത്ത്",
                author: "സുലൈമാൻ ഫൈസി കിഴിശ്ശേരി",
                slug: "umaviyya-khilaaphathth",
                visible: true,
                status: "published",
                _imageCollection: "books"
            },
            {
                id: "57iJx0eBBXQKKF2MMRM6",
                title: "അബ്ബാസിയ്യ ഖിലാഫത്ത്",
                author: "സുലൈമാൻ ഫൈസി കിഴിശ്ശേരി",
                slug: "abbaasiyya-khilaaphathth",
                visible: true,
                status: "published",
                _imageCollection: "books"
            }
        ]);

        expect(books.map(book => book.id)).to.deep.equal([
            "dHZYGX0Ca7afRrmrbGzD",
            "2RfPIDoGeKrEjk14hRBL",
            "57iJx0eBBXQKKF2MMRM6"
        ]);
    });
});
