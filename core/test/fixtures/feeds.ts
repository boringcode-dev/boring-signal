// Fixture documents for the user-feed tests (issue #39). Kept as exported
// strings so core tests stay free of node:fs and run unchanged in any
// runtime.

export const RSS2_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
     xmlns:dc="http://purl.org/dc/elements/1.1/"
     xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Example Engineering Blog</title>
    <link>https://blog.example.com/</link>
    <description>Notes on software.</description>
    <item>
      <title>Shipping fast &amp; safely</title>
      <link>https://blog.example.com/shipping-fast</link>
      <guid isPermaLink="false">post-1001</guid>
      <description><![CDATA[<p>A short <b>summary</b> with <a href="https://example.com">a link</a>.</p>]]></description>
      <pubDate>Tue, 03 Jun 2025 12:00:00 GMT</pubDate>
      <dc:creator>Jane Doe</dc:creator>
      <comments>https://blog.example.com/shipping-fast#comments</comments>
    </item>
    <item>
      <title>Guid-only item</title>
      <guid>https://blog.example.com/guid-only</guid>
      <description>No link element, but the guid is a permalink.</description>
    </item>
    <item>
      <title>No URL at all</title>
      <description>This item has neither a link nor a permalink guid.</description>
    </item>
  </channel>
</rss>`;

export const ATOM_FIXTURE = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title type="text">Atom Example</title>
  <link rel="self" type="application/atom+xml" href="https://atom.example.com/feed.xml"/>
  <link rel="alternate" type="text/html" href="https://atom.example.com/"/>
  <updated>2025-06-03T12:00:00Z</updated>
  <entry>
    <title>Relative links resolve</title>
    <id>tag:atom.example.com,2025:1</id>
    <link rel="alternate" type="text/html" href="/entries/relative"/>
    <updated>2025-06-03T12:00:00Z</updated>
    <summary>Entry summary text</summary>
    <author><name>Alice Example</name></author>
  </entry>
  <entry>
    <title>Second entry</title>
    <id>https://atom.example.com/entries/second</id>
    <link rel="alternate" href="https://atom.example.com/entries/second"/>
    <published>2025-06-01T08:30:00Z</published>
    <content type="html">&lt;p&gt;Content as escaped HTML&lt;/p&gt;</content>
  </entry>
</feed>`;

export const EMPTY_RSS_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Brand New Blog</title>
    <link>https://new.example.com/</link>
    <description>No posts yet.</description>
  </channel>
</rss>`;

export const EMPTY_ATOM_FIXTURE = `<?xml version="1.0" encoding="utf-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Empty Atom</title>
  <link rel="alternate" href="https://empty.example.com/"/>
</feed>`;

// Internal DTD entity declaration. The parser expands it once; nested
// entity references are not recursively expanded, so this is not a
// billion-laughs vector.
export const DTD_INTERNAL_RSS_FIXTURE = `<?xml version="1.0"?>
<!DOCTYPE rss [<!ENTITY site "Example">]>
<rss version="2.0">
  <channel>
    <title>&site; feed</title>
    <link>https://dtd.example.com/</link>
  </channel>
</rss>`;

// External entities must never be resolved (no file/URL access); the parser
// is expected to reject the document.
export const DTD_EXTERNAL_RSS_FIXTURE = `<?xml version="1.0"?>
<!DOCTYPE rss [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
<rss version="2.0">
  <channel>
    <title>&xxe;</title>
    <link>https://dtd.example.com/</link>
  </channel>
</rss>`;

export const OPML_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>Subscriptions</title></head>
  <body>
    <outline text="Engineering">
      <outline type="rss" text="Blog A" title="Blog A" xmlUrl="https://a.example.com/feed.xml" htmlUrl="https://a.example.com/"/>
      <outline type="rss" text="Blog B" xmlUrl="http://b.example.com/rss"/>
    </outline>
    <outline type="rss" text="Blog A duplicate" xmlUrl="https://a.example.com/feed.xml"/>
    <outline type="rss" text="Not a feed" xmlUrl="javascript:alert(1)"/>
    <outline text="Empty folder"/>
  </body>
</opml>`;

export const DISCOVERY_HTML_FIXTURE = `<!doctype html>
<html>
  <head>
    <title>Example site</title>
    <link rel="alternate" type="application/atom+xml" title="Atom" href="/atom.xml">
    <link rel="stylesheet" href="/style.css">
    <link rel="alternate" type="application/rss+xml" title="Main RSS" href="/rss.xml">
    <link rel="alternate" type="application/rss+xml" href="/rss.xml">
    <link rel="alternate" type="application/feed+json" title="JSON Feed" href="/feed.json">
    <link rel="alternate" type="text/html" hreflang="fr" href="/fr/">
  </head>
  <body>
    <p>No feed links below the fold.</p>
  </body>
</html>`;
